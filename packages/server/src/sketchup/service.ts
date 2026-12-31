import { isPreparing } from "../plugins/progress.js";
import { fingerprint, nativeOpening, nativePreparation, prepareMacBlank, prepareNativeCopy } from "../native-preparation.js";
import { createReadStream } from "node:fs";
import { randomUUID } from "node:crypto";
import { copyFile, constants, lstat, mkdir, open, realpath } from "node:fs/promises";
import { basename, extname, join, relative } from "node:path";
import { waitForLock } from "fs-native-extensions";
import type { Express } from "express";
import { z } from "zod";
import { sketchupInputs, sketchupReadOnly, sketchupOrigin, type SketchupModel, type SketchupOperation } from "@infinite-canvas/shared/sketchup";
import type { NativeFileSession } from "@infinite-canvas/shared/agent-runtime";
import type { FsStorage } from "../storage/fs-storage.js";
import { readDiskJson, writeDiskJson } from "../storage/records.js";
import { requestSignal } from "../server/request-signal.js";
import { nativeTrace, nativeFailure, nativePending } from "../native-operation.js";
import { openMacModel, SketchupClient } from "./client.js";
import { sketchupRoot, SketchupError } from "./install.js";
import { connectSketchup, windowsTemplate } from "./desktop.js";

const request = z.object({
    operationId: z.string().uuid().optional(),
    attempt: z.number().int().min(1).max(3).optional(),
    allowInstall: z.boolean().optional(),
    targetSession: z.string().uuid().optional(),
    action: z.enum(["fork", "create", "prepare", "resume", "begin", "tool", "snapshot", "reveal", "export"]),
    session: z.string().regex(/^[\w-]+$/), lease: z.string().uuid(), model: z.string().uuid().optional(),
    origin: sketchupOrigin.optional(), source: z.enum(["auto", "blank", "pick"]).optional(), existing: z.boolean().optional(), op: z.string().optional(), input: z.unknown().optional(),
}).strict();
type Binding = SketchupModel & { session: string; project?: string; relative: string };
const unavailable = () => new SketchupError("模型或项目归属已改变，请重新打开工作副本", "switched");
function ask<T>(signal: AbortSignal, action: string, fields = {}) {
    signal.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
        const id = randomUUID();
        function cleanup() { process.off("message", receive); signal.removeEventListener("abort", cancel); }
        function cancel() { cleanup(); reject(new SketchupError("已取消")); }
        function receive(data: any) {
            if (data?.type !== "sketchup-dialog-result" || data.id !== id) return;
            cleanup(); resolve(data.value);
        }
        process.on("message", receive);
        signal.addEventListener("abort", cancel, { once: true });
        process.send!({ type: "sketchup-dialog", id, action, ...fields });
    });
}
async function verified(path: string) {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size || relative(path, await realpath(path))) throw unavailable();
    return stat;
}
async function checkSkp(path: string) {
    const stat = await verified(path);
    const file = await open(path, "r");
    try {
        const { buffer } = await file.read(Buffer.alloc(32), 0, 32, 0);
        if (stat.size <= 32 || buffer.readUInt32BE() !== 0xfffeff0e || buffer.toString("utf16le", 4) !== "SketchUp Model") throw new SketchupError("未能验证保存的 SKP 文件");
    } finally { await file.close(); }
    return stat.size;
}

/** 仅挂在桌面凭证中间件之后。流连接持有整轮文件锁，刷新/退出/停止释放，不能跨会话借用。 */
export function mountSketchup(app: Express, storage: FsStorage, client = new SketchupClient(), root = sketchupRoot, mac = process.platform === "darwin", connect = connectSketchup) {
    type Owner = { id: string; session: string; signal: AbortSignal; model?: string; busy?: Promise<void>; status: (text: string) => void };
    let current: Owner | undefined;
    let active: { path: string; pid: number } | undefined;
    let queue = Promise.resolve();
    const mapping = (id: string) => join(storage.directory, "private", "sketchup", `${id}.json`);
    process.once("disconnect", () => { void client.close(); });
    app.post("/api/agent/sketchup/lock", async (req, res) => {
        const session = req.body?.session;
        if (typeof session !== "string" || !/^[\w-]+$/.test(session)) return void res.sendStatus(400);
        const signal = requestSignal(res);
        // One native waiter per service: a queue of blocking locks can exhaust the fs worker pool.
        const previous = queue;
        let release!: () => void;
        queue = new Promise<void>(resolve => { release = resolve; });
        let file: Awaited<ReturnType<typeof open>> | undefined;
        try {
            await previous;
            if (signal.aborted) return;
            await mkdir(root, { recursive: true, mode: 0o700 });
            file = await open(join(root, "machine.lock"), "a+", 0o600);
            await waitForLock(file.fd);
            if (signal.aborted) return;
            const owner: Owner = { id: randomUUID(), session, signal, status: text => { if (!signal.aborted) res.write(`${text}\n`); } };
            current = owner;
            res.setHeader("Content-Type", "application/x-ndjson");
            res.write(`${owner.id}\n`);
            await new Promise<void>(done => signal.addEventListener("abort", () => done(), { once: true }));
            if (current === owner) current = undefined;
            await owner.busy;
            await client.close();
        } finally {
            try { await file?.close(); } finally { release(); }
        }
    });
    app.post("/api/agent/sketchup", async (req, res) => {
        const parsed = request.safeParse(req.body);
        const owner = current;
        if (!parsed.success) return void res.sendStatus(400);
        if (!owner || owner.id !== parsed.data.lease) return void res.status(409).json({
            message: "工作副本连接已释放。", stage: "lease", code: "connection", retryable: true, outcome: "not_started",
        });
        if (owner.busy || owner.session !== parsed.data.session) return void res.sendStatus(403);
        const { action, operationId, session, model, origin, op, input } = parsed.data;
        const allowInstall = parsed.data.allowInstall === true && (action === "begin" || action === "prepare");
        const trace = nativeTrace(storage.directory, "sketchup", action, model, parsed.data.attempt);
        if (operationId) trace.operationId = operationId;
        let failure: ReturnType<typeof nativeFailure> | undefined;
        const signal = AbortSignal.any([requestSignal(res), owner.signal]);
        let release!: () => void;
        owner.busy = new Promise<void>(resolve => { release = resolve; });
        try {
            if (["create", "prepare", "begin", "resume"].includes(action) && isPreparing("sketchup")) {
                throw new SketchupError("SketchUp 连接组件正在安装，请安装完成后重试。", "installing");
            }
            const creating = action === "create" || action === "prepare";
            if (action === "prepare" && owner.model) throw unavailable();
            if (creating && model || !creating && origin) throw unavailable();
            const binding = model ? await readDiskJson<Binding>(mapping(model)) : undefined;
            if (!creating && (!binding || binding.session !== session || binding.id !== model)) throw unavailable();
            const node = binding?.origin ?? origin;
            const where = () => storage.projectOperation(async folders => {
                const row = await storage.read<NativeFileSession>("agentRecords", session);
                const location = await folders.workingDirectory(`session:${session}`);
                if (action === "prepare") {
                    if (row?.value?.pendingOrigin?.canvasId !== node?.canvasId || row?.value?.pendingOrigin?.nodeId !== node?.nodeId) throw unavailable();
                    if (row?.value?.pendingFile !== "sketchup" || row.value.cad || row.value.sketchup) throw unavailable();
                } else if (creating ? !!row : row?.value?.sketchup?.id !== model || location.project !== binding?.project) throw unavailable();
                const origin = row?.value?.sketchup?.origin;
                if (!creating && (origin?.canvasId !== node?.canvasId || origin?.nodeId !== node?.nodeId)) throw unavailable();
                if (node) {
                    const board = await storage.read<{ nodes: { id: string; type: string }[] }>("projects", node.canvasId);
                    if (!board?.value?.nodes.some(n => n.id === node.nodeId && n.type === "sketchup:model") ||
                        (await folders.workingDirectory(`canvas:${node.canvasId}`)).project !== location.project) throw unavailable();
                }
                return location;
            });
            const { cwd, project } = await where();
            if (relative(cwd, await realpath(cwd))) throw unavailable();
            const recheck = async () => {
                signal.throwIfAborted();
                const location = await where();
                if (location.cwd !== cwd || location.project !== project || relative(cwd, await realpath(cwd))) throw unavailable();
            };
            const context = { session, project, cwd, node, action: creating ? action : "open" };
            const opening = mac && (creating || action === "begin" || action === "resume")
                ? await nativeOpening(root, context, parsed.data, model) : undefined;
            const intent = opening?.row ?? parsed.data;
            if (opening) {
                trace.operationId = opening.row.operationId;
                trace.flags.editDispatched = false;
                if (opening.row.phase !== "prepared") {
                    trace.possibleDispatch = true;
                    trace.flags.openDispatched = true;
                    owner.status("正在恢复工作副本连接");
                }
            }
            const prep = creating ? await nativePreparation(root, intent, context) : undefined;
            const id = binding?.id ?? prep!.row.id;
            trace.model = id;
            const folder = join(cwd, "SketchUp", id);
            if (creating) {
                await mkdir(join(cwd, "SketchUp"), { recursive: true });
                if (relative(join(cwd, "SketchUp"), await realpath(join(cwd, "SketchUp")))) throw unavailable();
            }
            let name = binding?.name ?? "";
            if (binding && (name !== basename(name) || !/\.skp$/i.test(name))) throw unavailable();
            let target = join(folder, name);
            if (!creating) {
                if (relative(cwd, target) !== binding?.relative) throw unavailable();
                await verified(target);
            }
            const barrier = nativePending(root, id, session);
            const pending = await barrier.read();
            if (pending && ["snapshot", "fork", "export"].includes(action)) throw new SketchupError("部分操作未确认，暂不交付或复制工程文件。", "pending");
            if (action === "snapshot") {
                if (!model || owner.model !== model || !node) throw unavailable();
                await recheck();
                await checkSkp(target);
                const storageKey = `file:${randomUUID()}`;
                await storage.saveAsset("media", storageKey, createReadStream(target, { signal }), "application/octet-stream", session);
                await recheck();
                return void res.json({ storageKey });
            }
            if (action === "fork") {
                const destination = parsed.data.targetSession;
                if (!destination || destination === session) throw unavailable();
                const validate = async () => {
                    await recheck();
                    const other = await storage.projectOperation(folders => folders.workingDirectory(`session:${destination}`));
                    if (other.cwd !== cwd || other.project !== project || await storage.read("agentRecords", destination)) throw unavailable();
                };
                await validate();
                const operation = join(storage.directory, "private", "sketchup", `branch-${destination}.json`);
                const existing = await readDiskJson<{ source: string; model: SketchupModel; digest?: string }>(operation);
                if (existing) {
                    const copy = existing.model;
                    const record = await readDiskJson<Binding>(mapping(copy.id));
                    const file = join(cwd, "SketchUp", copy.id, copy.name);
                    if (!existing.digest || existing.source !== model || copy.id === model || record?.session !== destination ||
                        record.id !== copy.id || record.name !== copy.name || record.project !== project || record.origin || record.relative !== relative(cwd, file)) throw unavailable();
                    const bytes = await checkSkp(file);
                    if (await fingerprint(file) !== existing.digest || await fingerprint(target) !== existing.digest) throw unavailable();
                    await validate();
                    return void res.json({ model: copy, bytes });
                }
                const before = await verified(target);
                await checkSkp(target);
                const digest = await fingerprint(target);
                const newId = randomUUID();
                const copy = { id: newId, name: `分支-${newId}.skp` };
                const directory = join(cwd, "SketchUp", newId);
                const file = join(directory, copy.name);
                await writeDiskJson(operation, { source: model, model: copy, state: "pending" });
                await mkdir(directory);
                if (relative(directory, await realpath(directory))) throw unavailable();
                await copyFile(target, file, constants.COPYFILE_EXCL);
                const bytes = await checkSkp(file);
                if (bytes !== before.size || await fingerprint(file) !== digest || await fingerprint(target) !== digest) throw unavailable();
                const after = await verified(target);
                if (after.ino !== before.ino || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw unavailable();
                await validate();
                await writeDiskJson(mapping(newId), { ...copy, session: destination, project, relative: relative(cwd, file) });
                await writeDiskJson(operation, { source: model, model: copy, digest });
                return void res.json({ model: copy, bytes });
            }
            if (action === "reveal") {
                await ask(signal, "reveal", { file: target });
                return void res.json({ ok: true });
            }
            if (action === "export") {
                const dest = await ask<string>(signal, "export", { name });
                if (!dest) return void res.json({ cancelled: true });
                if (!/\.skp$/i.test(dest)) throw new SketchupError("另存文件需要使用 .skp 扩展名");
                await recheck(); await checkSkp(target);
                await copyFile(target, dest, constants.COPYFILE_EXCL).catch(() => { throw new SketchupError("另存失败，请选择未占用的新文件名"); });
                return void res.json({ ok: true });
            }
            const dispatch = async (operation: string, data: unknown, deadline = signal) => {
                await recheck();
                if (operation !== "new") await checkSkp(target);
                trace.stage = operation;
                const dispatchTool = (ticket?: string) => ticket
                    ? trace.edit(() => client.call(operation, target, data, deadline, ticket))
                    : client.call(operation, target, data, deadline);
                const verifyFile = async () => {
                    await recheck();
                    const bytes = await checkSkp(target);
                    signal.throwIfAborted();
                    return operation === "save" || operation === "confirm_camera" ? bytes : undefined;
                };
                if (action === "tool" && !sketchupReadOnly.has(operation as SketchupOperation)) {
                    return barrier.perform(operationId, operation, data, dispatchTool, verifyFile);
                }
                if (operation === "new") return barrier.perform(intent.operationId, operation, {}, dispatchTool, verifyFile);
                const value = await dispatchTool();
                const bytes = await verifyFile();
                return { value, bytes };
            };
            if (action === "tool") {
                if (!model || owner.model !== model || !op || !Object.hasOwn(sketchupInputs, op)) throw unavailable();
                const data = sketchupInputs[op as SketchupOperation].parse(input);
                const result = await dispatch(op, data);
                const ruby = result.value as { rubyError?: string } | undefined;
                if (op === "eval_ruby" && ruby?.rubyError) throw new SketchupError(ruby.rubyError, "script");
                return void res.json({ value: result.value, bytes: result.bytes, pending: !!await barrier.read() });
            }
            const prepare = async (launchYear?: string, major = Number(launchYear) - 2000) => {
                if (prep) {
                    const source = await prep.select(async () => {
                        owner.status("正在识别当前文件");
                        if (launchYear) return {};
                        const current = await client.call("active", "", {}, signal);
                        if (mac && !intent.existing && !current?.modified && !current?.path && current?.noDocument !== true) {
                            throw new SketchupError("无法确认当前模型，请先保存或明确选择新建空白模型。", "document_unknown");
                        }
                        return current;
                    }, () => ask<string>(signal, "pick"));
                    if (source && !/\.skp$/i.test(source)) throw new SketchupError("请选择 SKP 文件");
                    name = `${source ? basename(source, extname(source)) : "未命名"}-${id.slice(0, 8)}.skp`;
                    target = join(folder, name);
                    await recheck();
                    if (opening?.row.phase === "prepared") await opening.save("prepared");
                    if (mac && !source) {
                        if (!prep.row.copied) owner.status("正在创建空白 SKP 文件");
                        await prepareMacBlank("skp", target, prep, checkSkp, trace.flags, major);
                    } else if (!prep.row.copied) {
                        owner.status("正在创建工作副本");
                        const original = source || (launchYear ? await windowsTemplate(launchYear) : undefined);
                        const digest = await prepareNativeCopy(target, original, checkSkp, trace.flags);
                        if (!source && original) prep.row.templateDigest = digest;
                        prep.row.copied = true;
                        trace.flags.step = "copy_commit";
                        await prep.save();
                        delete trace.flags.step;
                    }
                    if (relative(folder, await realpath(folder))) throw unavailable();
                }
                await recheck();
                if (launchYear) await checkSkp(target);
                return target;
            };
            trace.stage = "connect";
            const ready = await client.mcp.connect(signal, () => connect(client,
                (op, fields) => ask(signal, op, { ...fields, session }), signal, owner.status, prepare,
                opening?.row.pid ?? (active?.path === target ? active.pid : undefined), !!opening && opening.row.phase !== "prepared", allowInstall,
                opening && {
                    explicitBlank: intent.source === "blank",
                    automatic: !!prep && prep.row.source === undefined && (!intent.source || intent.source === "auto"),
                    async sent(pid) {
                        trace.flags.step = "file_launch";
                        opening.row.launched = true;
                        opening.row.pid = pid;
                        await opening.save("sent");
                        trace.possibleDispatch = true;
                        trace.flags.openDispatched = true;
                    },
                }));
            if (!ready.launched) await prepare(undefined, ready.major);
            const blank = prep && !prep.row.source && (mac || !(await barrier.lookup(intent.operationId!, "new", {})).completed);
            if (opening) {
                trace.stage = "open";
                const row = opening.row;
                const resume = row.phase !== "prepared";
                if (resume && (row.pid !== undefined && row.pid !== ready.pid || row.instance !== undefined && ready.instance !== row.instance)) {
                    throw new SketchupError("SketchUp 实例已改变，请重新确认连接。", "instance_changed");
                }
                await recheck();
                await checkSkp(target);
                trace.flags.instanceMatched = true;
                row.pid = ready.pid; row.instance = ready.instance;
                const request = { operationId: row.operationId, pid: ready.pid, blank: !!blank, adopt: row.launched };
                signal.throwIfAborted();
                await opening.save(resume ? row.phase : "sent");
                try {
                    trace.possibleDispatch = true;
                    trace.flags.step = resume ? "open_status" : "open_request";
                    if (!resume) owner.status("正在打开 SketchUp 工作副本");
                    const { budget } = await openMacModel(client, target, request, resume, signal, owner.status, dispatched => {
                        trace.flags.step = "open_status";
                        trace.flags.openDispatched = dispatched;
                    });
                    trace.flags.step = "document_identity";
                    trace.flags.targetMatched = true;
                    await opening.save("activated");
                    owner.status("正在确认文件身份");
                    await recheck();
                    if (blank) await prepareMacBlank("skp", target, prep, checkSkp, trace.flags, ready.major);
                    else await checkSkp(target);
                    budget.throwIfAborted();
                } catch (error) {
                    if (error instanceof SketchupError && error.code === "open_rejected") trace.flags.openDispatched = true;
                    if (!resume && error instanceof SketchupError && error.notStarted && trace.flags.step === "open_request") {
                        trace.flags.openDispatched = false;
                        await opening.save("prepared");
                    }
                    throw error;
                }
            } else await dispatch(blank ? "new" : "open", {
                launched: ready.launched || !!(blank && prep.row.templateDigest), templateDigest: prep?.row.templateDigest,
            });
            const info: SketchupModel = { id, name, origin: node };
            if (creating) await writeDiskJson(mapping(id), { ...info, project, session, relative: relative(cwd, target) });
            if (pending && !creating) {
                owner.status("正在核对上次操作");
                for (const op of ["get_model_info", "list_layers", "list_components"]) await dispatch(op, {});
            }
            if (opening) trace.flags.step = "bound";
            await opening?.save("bound");
            if (opening && creating) owner.status("工作副本已就绪");
            owner.model = id;
            active = { path: target, pid: ready.pid };
            res.json({ model: info, pending: !!await barrier.read(), screenshot: ready.screenshot === true });
        } catch (error) {
            failure = nativeFailure(error, trace.stage, trace.possibleDispatch, trace.flags.openDispatched);
            res.status(failure.code === "script" || failure.code === "parameters" ? 422 : 400).json(failure);
        } finally {
            trace.finish(failure?.code ?? (signal.aborted ? "cancelled" : "ok"), failure?.outcome, failure?.diagnostic);
            owner.busy = undefined; release();
        }
    });
    return client.mcp;
}
