import { agentDocumentSchema } from "@infinite-canvas/shared/agent-document";
import { documentCopies, verifyDocuments } from "../codex/documents.js";
import { mountArtifacts } from "./agent-artifacts.js";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { appendFile, realpath, mkdir } from "node:fs/promises";
import path from "node:path";
import type { Express } from "express";
import { z } from "zod";
import { agentVisionSchema, agentPermissionSchema, proposalMode, nativeFileMode, type NativeFileSession, agentBindingSchema, agentInputSchema, forkSchema, steerSchema, codexAnswersSchema } from "@infinite-canvas/shared/agent-runtime";
import { accountChannelPrefix } from "@infinite-canvas/shared/models";
import { desktopChannels, findChannelGroup } from "../models/channels.js";
import type { FsStorage } from "../storage/fs-storage.js";
import { requestSignal } from "./request-signal.js";
import { bundle, install, installed, platform, root, runtime } from "../codex/install.js";
import { version } from "../codex/packages.js";
import { discoverSkills, selectedSkills } from "../codex/skills.js";
import { codexRequestTooLarge } from "../codex/errors.js";
import { type Run, channelHome, clearAuth, ownsThread, runCodex } from "../codex/process.js";

const skillIds = z.array(z.string().regex(/^[a-f0-9]{64}$/));
const body = z.object({
    reconcile: z.boolean().optional(), skillIds: skillIds.optional(), adoptGoal: z.boolean().optional(), resumeGoal: z.boolean().optional(),
    goalResult: z.string().optional(), goalAction: z.enum(["probe", "read", "pause", "clear"]).optional(),
    permission: agentPermissionSchema.default("ask"),
    controlId: z.string().uuid().optional(), roundId: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(), binding: agentBindingSchema, member: z.string().regex(/^(canvas|session):.+/).optional(),
    fork: forkSchema.optional(),
    mode: z.enum(["fork", "run", "archive", "check", "test", "compact", "goal"]),
    input: agentInputSchema.default([]), documents: z.array(agentDocumentSchema).optional(),
    instructions: z.string().default(""), effort: z.enum(["auto","low","medium","high","xhigh"]).optional(),
});
const inside = (base: string, child: string) => {
    const relative = path.relative(base,child);
    return !relative || (!relative.startsWith("..") && !path.isAbsolute(relative));
};
function delegatedSession(id: string) {
    if (!id.startsWith("plugin:")) return id.startsWith("delegate:");
    try {
        const [,, thread] = JSON.parse(id.slice(id.indexOf("[")));
        return typeof thread !== "string" || thread.startsWith("delegate:");
    } catch { return true; }
}
function validTarget(member: string, source: string, target: string) {
    if (source === target || source.startsWith("delegate:")) return false;
    if (member.startsWith("session:")) return member === `session:${source}` && z.string().uuid().safeParse(target).success;
    if (!source.startsWith("plugin:")) return z.string().uuid().safeParse(target).success;
    const prefix = source.split("[")[0];
    if (!target.startsWith(prefix)) return false;
    const [canvas, node, id] = JSON.parse(source.slice(prefix.length));
    const [other, destination, next] = JSON.parse(target.slice(prefix.length));
    return member === `canvas:${canvas}` && canvas === other && node === destination && !id.startsWith("delegate:") && z.string().uuid().safeParse(next).success;
}
export function mountAgents(app: Express, storage: FsStorage) {
    async function openFolder(target: string) {
        const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
        const child = spawn(command, [target], { detached: true, stdio: "ignore" });
        await new Promise<void>((resolve,reject) => { child.once("spawn",resolve);child.once("error",reject); });
        child.unref();
    }
    mountArtifacts(app, storage, openFolder);
    const replies = new Map<string,(result: unknown, sessionId?: string) => boolean>();
    const running = new Map<AbortController, z.infer<typeof body>["mode"]>();
    const threads = new Map<string, { controller: AbortController; sessionId: string; groupId: string;
        steer?: Parameters<NonNullable<Run["controlTurn"]>>[1]; controlId?: string; control?: Parameters<NonNullable<Run["controlGoal"]>>[0] }>();
    const activeProjects = new Map<AbortController,string>();
    const accountSignals = new WeakSet<AbortSignal>();
    const folders = storage.folders;
    app.post("/api/agent/vision-diagnostics", async (req, res) => {
        const report = agentVisionSchema.safeParse(req.body);
        if (!report.success) return void res.sendStatus(400);
        try {
            const directory = path.join(storage.directory, "private");
            await mkdir(directory, { recursive: true, mode: 0o700 });
            const entry = { time: new Date().toISOString(), event: "agent-vision", ...report.data };
            await appendFile(path.join(directory, "agent-diagnostics.log"), JSON.stringify(entry) + "\n", { mode: 0o600 });
            res.sendStatus(204);
        } catch { res.sendStatus(500); }
    });
    app.get("/api/agent/status", async (_,res) => {
        const account = desktopChannels.get(storage);
        res.json({ installed: Boolean(bundle.sha256) && await installed(), supported: Boolean(bundle.sha256), version, platform, runtime,
            fallback: folders.local.fallback, parent: folders.local.parent, running: [...running.values()].filter(mode => mode !== "check").length,
            cloud: account && { groupId: `${accountChannelPrefix}${account.userId}:models`, models: account.codexModels, model: account.defaultCodexModel, ready: !!account.apiKey } });
    });
    app.post("/api/agent/folder", async (req,res) => {
        try {
            const {action, id, selected} = z.object({action:z.enum(["detach","inspect","ensure","open","change","import","relocate","fallback","parent","runtime"]), id:z.string().regex(/^[\w-]+$/).optional(),selected:z.string().optional()}).parse(req.body);
            const update = <T>(operation: (folders: FsStorage["folders"]) => Promise<T>) => storage.projectOperation(f => {
                if (id && [...activeProjects.values()].includes(id)) throw Error("请先停止项目中的任务");
                return operation(f);
            });
            let target = selected && await realpath(selected);
            if (target && (!path.isAbsolute(selected!) || inside(target,storage.directory) || inside(root,target) || inside(target,root) || inside(path.join(storage.directory,"private"),target) || target.split(path.sep).includes(".canvas"))) throw Error("请选择独立的工作文件夹");
            if (action === "detach" && id) {
                await update(f => f.detach(id));
                return void res.json({});
            }
            if (action === "inspect" && target) {
                const project = await realpath(path.join(target,".canvas")).catch(() => null);
                return void res.json({project: !!project});
            }
            if (target && (action === "fallback" || action === "parent")) await storage.projectOperation(f => f.configure({ [action]: target }));
            else if (action === "import" || action === "relocate") {
                if (!target || action === "relocate" && !id) throw Error("请选择项目目录");
                return void res.json({id:await update(f => f.open(target!,id))});
            } else if (action === "change" || action === "ensure") {
                if (action === "change" && (!id || !target)) throw Error("请选择项目目录");
                target = action === "change" ? await update(f => f.ensure(id,target)) : await storage.projectOperation(f => f.ensure(id));
            } else {
                target = action === "runtime" ? runtime : action === "parent" ? folders.local.parent : await storage.projectOperation(f => f.ensure(id));
                if (action === "parent") await mkdir(target,{recursive:true});
                await openFolder(target);
            }
            res.json({path:target});
        } catch (error) { res.status(400).json({ message: error instanceof Error && !('code' in error) ? error.message : "目录不可用，请检查权限或重新定位" }); }
    });
    const skillScope = z.object({ projectId: z.string().regex(/^[\w-]+$/).optional(), groupId: z.string().optional() });
    app.post(["/api/agent/skills/list", "/api/agent/skills/read"], async (req, res) => {
        const read = req.path.endsWith("/read");
        const data = skillScope.extend({ ids: skillIds.optional() }).strict().safeParse(req.body);
        if (!data.success || read !== Boolean(data.data.ids)) return void res.sendStatus(400);
        try {
            const { projectId, groupId, ids } = data.data;
            const signal = requestSignal(res);
            const project = projectId ? Object.hasOwn(folders.local.folders, projectId)
                ? await folders.ensure(projectId).catch(() => undefined) : undefined : folders.local.fallback;
            const group = groupId && await findChannelGroup(storage, groupId).catch(() => undefined);
            const home = group && groupId ? channelHome(storage.directory, groupId) : undefined;
            const skills = await discoverSkills(project, home, signal);
            if (group) group.signal?.throwIfAborted();
            res.setHeader("Cache-Control", "no-store");
            res.json(ids ? selectedSkills(skills, ids).map(({ id, name, body }) => ({ id, name, body }))
                : skills.map(({ id, name, description, source }) => ({ id, name, description, source })));
        } catch { res.status(400).json({ message: "技能不可用，请检查项目及技能目录。" }); }
    });
    app.post("/api/agent/session", async (req,res) => {
        const data = body.pick({ sessionId: true, binding: true }).safeParse(req.body);
        if (!data.success || !data.data.sessionId || data.data.binding.engineId !== "codex") return void res.sendStatus(400);
        res.json({ available: await ownsThread(storage.directory, data.data.binding, data.data.sessionId) });
    });
    app.post("/api/agent/steer", async (req, res) => {
        const parsed = steerSchema.safeParse(req.body);
        if (!parsed.success) return void res.status(400).json({ result: "rejected" });
        const data = parsed.data;
        const live = threads.get(data.nativeThreadId);
        if (delegatedSession(data.sessionId) || !live?.steer || live.controller.signal.aborted || data.controlId !== live.controlId ||
            data.sessionId !== live.sessionId || data.groupId !== live.groupId) return void res.json({ result: "rejected" });
        res.json({ result: await live.steer(data) });
    });
    app.post("/api/agent/reply", (req,res) => {
        const respond = replies.get(req.body?.id);
        if (!respond) return void res.sendStatus(409);
        if (!respond(req.body.result, req.body.sessionId)) return void res.sendStatus(400);
        res.sendStatus(204);
    });
    app.post(["/api/agent/install", "/api/agent/run", "/api/agent/fork", "/api/agent/goal"], async (req,res) => {
        const controller = new AbortController();
        const copies = documentCopies(storage);
        const own = new Set<string>();
        const connection = AbortSignal.any([controller.signal,requestSignal(res)]);
        res.type("application/x-ndjson");
        const emit = (event: unknown) => { if (!connection.aborted && !res.destroyed) res.write(JSON.stringify(event) + "\n"); };
        let secret = "";
        try {
            if (req.path.endsWith("/install")) {
                await install(z.enum(["cdn","official"]).parse(req.body.source),(bytes, total, stage) => emit({ type: "progress", bytes, total, stage }),connection);
                await folders.ensure();
                await mkdir(folders.local.parent,{ recursive:true });
            } else {
                const input = body.parse(req.body);
                const { binding, member } = input;
                if ((input.mode === "fork") !== req.path.endsWith("/fork") || (input.mode === "fork") !== !!input.fork) throw Error("分支请求无效");
                if (input.fork && (binding.engineId !== "codex" || !binding.nativeThreadId || !member || !input.sessionId || !validTarget(member, input.sessionId, input.fork.targetSessionId))) throw Error("对话归属不匹配");
                if ((input.mode === "goal") !== req.path.endsWith("/goal") || (input.adoptGoal && input.resumeGoal)
                    || (input.goalResult && !input.resumeGoal)) throw Error("无效的目标请求");
                if (!["check", "test"].includes(input.mode) && !input.sessionId) throw Error("缺少应用会话标识");
                if (binding.engineId !== "codex" || !await installed()) throw Error("请先安装指定版本的 Codex");
                running.set(controller, input.mode);
                const {channel,group,signal:account} = await findChannelGroup(storage,binding.groupId);
                if (!group.apiKey) throw Error("原账号或渠道未授权，请检查 Codex 配置");
                // check 只登录，不创建线程或调用模型。
                if (input.mode !== "check" && (!group.models.some(m => m.name === binding.model && m.capability === "text")
                    || account && !desktopChannels.get(storage)?.codexModels?.includes(binding.model))) {
                    throw Error("模型不可用，请检查 Codex 配置");
                }
                secret = group.apiKey;
                if (account && !accountSignals.has(account)) {
                    accountSignals.add(account);
                    account.addEventListener("abort", () => { void clearAuth(storage.directory,binding.groupId).catch(() => {}); }, {once:true});
                }
                const signal = account ? AbortSignal.any([connection,account]) : connection;
                const claim = (id: string) => {
                    if (threads.has(id)) throw Error("当前原生会话正在运行");
                    threads.set(id, { controller, groupId: binding.groupId, sessionId: input.sessionId!, controlId: input.controlId });
                };
                if (binding.nativeThreadId) {
                    const live = threads.get(binding.nativeThreadId);
                    if (input.mode === "goal" && (live || input.controlId)) {
                        if (!live?.control || !input.controlId || input.controlId !== live.controlId || live.controller.signal.aborted ||
                            live.sessionId !== input.sessionId || live.groupId !== binding.groupId ||
                            (input.goalAction !== "read" && input.goalAction !== "pause")) throw Error("目标运行已改变，请重新核对");
                        const status = await live.control(input.goalAction);
                        emit({ type: "goal-state", status: status ?? null });
                        emit({ type: "completed" });
                        return;
                    }
                    claim(binding.nativeThreadId);
                }
                const { cwd } = await storage.projectOperation(async folders => {
                    const directory = await folders.workingDirectory(member);
                    if (input.fork && member?.startsWith("session:")) {
                        const target = await folders.workingDirectory(`session:${input.fork.targetSessionId}`);
                        if (target.cwd !== directory.cwd || target.project !== directory.project) throw Error("原项目已改变");
                    }
                    if (directory.project) activeProjects.set(controller,directory.project);
                    return directory;
                });
                const ask: Run["ask"] = (event, prompt) => new Promise((resolve,reject) => {
                    signal.throwIfAborted();
                    const id = randomUUID();
                    const cleanup = () => {
                        own.delete(id);
                        replies.delete(id);
                        signal.removeEventListener("abort", cancel);
                        prompt?.signal.removeEventListener("abort", expired);
                    };
                    const cancel = () => { cleanup(); reject(Error("操作已取消")); };
                    const expired = () => { cleanup(); emit({ type: "questions-expired", id }); resolve(undefined); };
                    own.add(id);
                    replies.set(id, (result, sessionId) => {
                        // A question payload must never be interpreted as a truthy approval or a tool receipt.
                        if (!prompt && (sessionId !== undefined || ("type" in event && event.type === "approval" && typeof result !== "boolean"))) return false;
                        if (prompt) {
                            const parsed = codexAnswersSchema.safeParse(result);
                            if (sessionId !== input.sessionId || !parsed.success) return false;
                            const { answers } = parsed.data;
                            if (Object.keys(answers).length !== prompt.questions.length || prompt.questions.some(q => !Object.hasOwn(answers, q.id))) return false;
                            result = parsed.data;
                            // Acknowledge on the same stream before the native turn can resume or finish.
                            emit({ type: "questions-answered", id, entries: prompt.questions.map(q => q.isSecret ? { hidden: true }
                                : { question: q.question, answer: answers[q.id].answers.join("\n") || undefined }) });
                        }
                        cleanup();
                        resolve(result);
                        return true;
                    });
                    signal.addEventListener("abort",cancel,{once:true});
                    prompt?.signal.addEventListener("abort", expired, { once: true });
                    emit({ ...event, id });
                });
                const creation = input.sessionId && member === `session:${input.sessionId}`
                    ? (await storage.read<NativeFileSession>("agentRecords", input.sessionId))?.value : undefined;
                const fileMode = nativeFileMode(creation);
                const preview = !!proposalMode(binding.interaction);
                if (input.mode === "run" && input.documents?.length) await verifyDocuments(storage, input.sessionId!, member, input.documents);
                const documentContext = input.mode === "run" ? await copies.prepare(cwd, input.documents, preview, signal) : undefined;
                await runCodex({ ...input, documentContext, cad: fileMode === "cad", sketchup: fileMode === "sketchup", binding, cwd, workspace: storage.directory, baseUrl: channel.baseUrl, apiKey: secret, signal, ask,
                    emit, claimThread: claim,
                    controlTurn: input.controlId && input.sessionId && !delegatedSession(input.sessionId) ? (id, steer) => {
                        const live = threads.get(id);
                        if (live?.controller === controller) live.steer = !steer ? undefined : async data => {
                            const note = await copies.prepare(cwd, data.documents, preview, signal);
                            if (note) data.input.push({ type: "text", text: note });
                            return steer(data);
                        };
                    } : undefined,
                    controlGoal(control) {
                        const live = threads.get(binding.nativeThreadId!);
                        if (live?.controller === controller) live.control = control;
                    },
                });
            }
            emit({type:"completed"});
        } catch (error) {
            const message = error instanceof Error && !(error instanceof z.ZodError) && !("code" in error) ? error.message : "本地操作失败，请检查安装、渠道与目录权限";
            const tooLarge = codexRequestTooLarge(message);
            emit({ type: "error", message: tooLarge ? "Codex 请求内容过大（HTTP 413）。请减少附图，或先压缩上下文；若仍失败，请新建对话继续。"
                : message === "MODEL_CONFIG_MISSING" ? "原账号或渠道未授权，请检查 Codex 配置" : secret ? message.replaceAll(secret, "***") : message });
        } finally {
            for (const id of own) replies.delete(id);
            for (const [id, live] of threads) if (live.controller === controller) threads.delete(id);
            await copies.dispose();
            activeProjects.delete(controller);
            running.delete(controller);
            res.end();
            controller.abort();
        }
    });
    return () => { for (const run of running.keys()) run.abort(); };
}
