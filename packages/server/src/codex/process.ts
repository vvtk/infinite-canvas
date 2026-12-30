import { sketchupFramingPrompt } from "@infinite-canvas/shared/sketchup";
import { nativeProgress } from "./progress.js";
import { discoverSkills, selectedSkills, skillInputs } from "./skills.js";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { executable, root, runtime } from "./install.js";
import { readDiskJson, writeDiskJson } from "../storage/records.js";
import { version } from "./packages.js";
import type { AgentPermissionMode, AgentFork, AgentSteerRequest, AgentSteerResult } from "@infinite-canvas/shared/agent-runtime";
import { nativeFilePrompt, nativeGoalStatusSchema, type NativeGoalStatus, codexQuestionSchema, proposalMode, type CodexQuestion, type CodexBinding } from "@infinite-canvas/shared/agent-runtime";
import { appendFile } from "node:fs/promises";
import { codexRequestTooLarge, codexSystemErrorMessage, parseCodexSystemError } from "./errors.js";

export const digest = (id: string) => createHash("sha256").update(id).digest("hex");
export type Run = {
    permission?: AgentPermissionMode;
    documentContext?: string; roundId?: string; fork?: AgentFork; member?: string;
    controlTurn?(id: string, steer?: (request: AgentSteerRequest) => Promise<AgentSteerResult>): void;
    reconcile?: boolean; resumeGoal?: boolean; goalResult?: string;
    claimThread?(id: string): void;
    controlGoal?: (control: (action: "read" | "pause") => Promise<NativeGoalStatus | undefined>) => void;
    goalAction?: "probe" | "read" | "clear" | "pause";
    adoptGoal?: boolean; cad?: boolean; sketchup?: boolean; sessionId?: string; binding: CodexBinding; cwd: string; workspace: string; apiKey: string; baseUrl: string;
    signal: AbortSignal; instructions: string; input: unknown[]; skillIds?: string[]; effort?: string;
    mode: "fork" | "run" | "check" | "archive" | "compact" | "test" | "goal";
    emit(event: unknown): void; ask(event: object, input?: { questions: CodexQuestion[]; signal: AbortSignal }): Promise<any>;
};
const tools = [
    { type: "function", name: "list_canvas_tools", description: "列出当前场景允许的业务工具、说明及参数，在安装插件后刷新。", inputSchema: { type: "object", properties: {} } },
    { type: "function", name: "call_canvas_tool", description: "按列表中的名称和参数执行当前场景的工具。", inputSchema: { type: "object", properties: { name: { type: "string" }, input: { type: "object", additionalProperties: true } }, required: ["name", "input"] } },
];
export function channelHome(workspace: string, groupId: string) {
    return path.join(root, "homes", digest(workspace), digest(groupId));
}
export async function clearAuth(workspace: string, groupId: string) {
    await rm(path.join(channelHome(workspace, groupId), "auth.json"), { force: true });
}
type ThreadRecord = {
    sessionId: string; groupId: string; model: string; path?: string; member?: string; directoryId: string; cad: boolean; sketchup?: boolean;
    rounds: { id: string; first: string; last: string }[];
};
function sessionFile(workspace: string, threadId: string) {
    return path.join(workspace, "private", "codex-threads", `${digest(threadId)}.json`);
}
export async function ownsThread(workspace: string, binding: CodexBinding, sessionId: string) {
    if (!binding.nativeThreadId) return false;
    const record = await readDiskJson<{ sessionId: string; groupId: string; model: string; path?: string }>(sessionFile(workspace, binding.nativeThreadId));
    if (!record || record.sessionId !== sessionId || record.groupId !== binding.groupId) return false;
    return !record.path || await stat(record.path).then(file => file.isFile(), () => false);
}
async function recordCodexSystemError(workspace: string, baseUrl: string, status: unknown) {
    const error = parseCodexSystemError(status);
    try {
        const host = new URL(baseUrl).hostname;
        const file = path.join(workspace, "private", "agent-diagnostics.log");
        await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        await appendFile(file, JSON.stringify({ time: new Date().toISOString(), event: "codex-system-error", host, ...error }) + "\n", { encoding: "utf8", mode: 0o600 });
    } catch { /* Diagnostics must not change the agent result. */ }
    return error;
}

export async function runCodex(run: Run) {
    const { binding, signal, cwd, mode, emit, ask } = run;
    if (binding.nativeThreadId && !await ownsThread(run.workspace, binding, run.sessionId!)) throw Error("本机缺少原生会话，请基于记录新建对话");
    const interaction = mode === "run" ? binding.interaction : undefined;
    const preview = proposalMode(interaction);
    const target = interaction?.mode === "goal" && !preview ? interaction : undefined;
    const goal = target?.goal;
    const activating = !!goal && (run.adoptGoal || run.resumeGoal);
    const native = activating && target?.execution !== "single";
    // 原生工程通过工作台工具操作副本，不向 Codex 开放系统命令或额外权限。
    const restricted = run.cad || run.sketchup || preview;
    const full = mode === "run" && !restricted && run.permission === "full";
    const permissions = full ? ":danger-full-access" : "canvas";
    const approvalPolicy = restricted || full ? "never" : "on-request";
    let approvalsReviewer = mode === "run" && !restricted && run.permission === "auto" ? "auto_review" : "user";
    const home = channelHome(run.workspace, binding.groupId);
    await mkdir(home, { recursive: true, mode: 0o700 });
    const base = run.baseUrl.replace(/\/+$/, "");
    const url = new URL(base.endsWith("/v1") ? base : `${base}/v1`);
    if (!/^https?:$/.test(url.protocol) || url.password || url.username || url.search || url.hash) throw Error("渠道 API 地址无效");
    const settings = `cli_auth_credentials_store = "file"
openai_base_url = ${JSON.stringify(url.href)}
approval_policy = "on-request"
default_permissions = "canvas"
${process.platform === "win32" ? 'features.prefer_mxc = true\nwindows.sandbox = "unelevated"\n' : ""}[permissions.canvas.filesystem]
":root" = "read"
":workspace_roots" = "write"
[permissions.canvas.network]
enabled = false
`;
    await writeFile(path.join(home, "config.toml"), settings, { mode: 0o600 });
    signal.throwIfAborted();
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(path|systemroot|windir|comspec|pathext|userprofile|home|appdata|localappdata|temp|tmp|lang|shell|https?_proxy|no_proxy)$/i.test(key)));
    const files = `permissions.canvas.filesystem={ ":root"="read", ":workspace_roots"="write", ${JSON.stringify(path.join(cwd, ".canvas"))}="read" }`;
    // Per-process overrides only: other conversations may be using this CODEX_HOME concurrently.
    const settingsForRun = restricted ? [
        'permissions.canvas.filesystem={ ":workspace_roots"="read" }', 'approval_policy="never"',
        ...(preview ? ["features.goals=false"] : []),
        ...["shell_tool", "unified_exec", "computer_use", "browser_use", "view_image", "plugins", "code_mode", "multi_agent"].map(key => `features.${key}=false`),
    ] : full ? ['approval_policy="never"'] : [files];
    // 只给本次进程传入权限，不能把完全访问写进同渠道共享的配置。
    settingsForRun.push(`default_permissions="${permissions}"`);
    if (!full) settingsForRun.push('web_search="disabled"');
    if (target && !native) settingsForRun.push("features.goals=false");
    if (mode === "run") settingsForRun.push("features.default_mode_request_user_input=true");
    if (run.effort && run.effort !== "auto") settingsForRun.push(`model_reasoning_effort=${JSON.stringify(run.effort)}`);
    const child = spawn(executable, ["app-server", ...settingsForRun.flatMap(value => ["-c", value])], {
        cwd: home, windowsHide: true, env: { ...env, CODEX_HOME: home, PATH: `${path.join(runtime, "codex-path")}${path.delimiter}${process.env.PATH}` },
    });
    child.stderr.resume();
    let id = 0, threadId = "", turnId = "", final = false;
    let awaitingPlan = preview === "plan", fallbackPlan = false;
    let inTurn = false, stopping = false, turns = 0;
    let waiting = 0, retrying = false, compacting = false;
    const supplements = new Map<string, Promise<AgentSteerResult>>();
    const echoed = new Set<string>();
    function steer(request: AgentSteerRequest) {
        const { messageId, expectedTurnId, input } = request;
        const existing = supplements.get(messageId);
        if (existing) return existing;
        if (mode !== "run" || !inTurn || stopping || final || signal.aborted || waiting || retrying || compacting ||
            expectedTurnId !== turnId || request.nativeThreadId !== threadId) return Promise.resolve<AgentSteerResult>("rejected");
        const receipt = rpc("turn/steer", { threadId, expectedTurnId, clientUserMessageId: messageId, input })
            .then<AgentSteerResult, AgentSteerResult>(r => r.turnId === expectedTurnId ? "accepted" : "unconfirmed",
                error => echoed.has(messageId) ? "accepted" : error.rpcCode != null ? "rejected" : "unconfirmed");
        supplements.set(messageId, receipt);
        return receipt;
    }
    const seenTurns = new Set<string>();
    const progressForTurn = (usage?: import("@infinite-canvas/shared/agent-runtime").AgentTokenSnapshot) =>
        nativeProgress(patch => emit({ type: "snapshot", threadId, turnId, patch }), usage, run.apiKey);
    let progress = progressForTurn();
    let goalStatus: NativeGoalStatus | undefined;
    function updateGoal(status: unknown) {
        const next = status == null ? undefined : nativeGoalStatusSchema.parse(status);
        if (goalStatus === next) return;
        goalStatus = next;
        emit({ type: "goal-state", status: next ?? null });
        if (turns && !inTurn && next !== "active") finish();
    }
    const inputs = new Map<string | number, AbortController>();
    const pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
    let finish!: (error?: Error) => void;
    const ended = new Promise<Error | undefined>(resolve => { finish = resolve; });
    const fail = (error: Error) => {
        for (const request of pending.values()) request.reject(error);
        pending.clear();
        finish(error);
    };
    child.once("error", () => fail(Error("Codex 启动失败，请检查安装")));
    child.stdin.on("error", () => fail(Error("Codex 通信中断")));
    child.once("exit", () => fail(Error("Codex 进程已退出")));
    const send = (message: unknown) => { if (child.stdin.writable) child.stdin.write(JSON.stringify(message) + "\n"); };
    const rpc = (method: string, params: unknown) => new Promise<any>((resolve, reject) => {
        if ((signal.aborted && method !== "thread/goal/set") || !child.stdin.writable) return reject(Error("Codex 已停止"));
        pending.set(++id, { resolve, reject });
        send({ id, method, params });
    });
    const interrupt = () => {
        if (threadId && turnId) send({ id: ++id, method: "turn/interrupt", params: { threadId, turnId } });
    };
    const readGoal = async () => (await rpc("thread/goal/get", { threadId })).goal;
    const pause = async () => {
        if (goalStatus === "active") {
            const result = await rpc("thread/goal/set", { threadId, status: "paused", origin: "user" });
            updateGoal(result.goal.status);
        }
        return goalStatus;
    };
    const abort = async () => {
        stopping = true;
        try { await pause(); } catch { /* The next explicit resume checks the native state. */ }
        interrupt(); fail(Error("已停止"));
    };
    signal.addEventListener("abort", abort, { once: true });
    async function receive(line: string) {
        if (final) return;
        const { id, method, params: p, error, result } = JSON.parse(line);
        if (!method) {
            const request = pending.get(id);
            pending.delete(id);
            if (error) request?.reject(Object.assign(Error(error.message), { rpcCode: error.code })); else request?.resolve(result);
            return;
        }
        if (mode === "fork" && method === "turn/started") {
            seenTurns.add(p.turn.id);
            child.kill();
            throw Error("分支意外启动，已中止");
        }
        if (signal.aborted || (p?.threadId && p.threadId !== threadId)) return;
        if (method === "thread/status/changed" && p.status.type === "systemError") {
            return void recordCodexSystemError(run.workspace, run.baseUrl, p.status).then(error => fail(Error(codexSystemErrorMessage(error))));
        }
        if (native && method === "thread/goal/updated" && p.goal.objective === goal) return updateGoal(p.goal.status);
        if (native && method === "thread/goal/cleared" && turns) return updateGoal(null);
        if (method === "turn/started") {
            if (seenTurns.has(p.turn.id)) return;
            seenTurns.add(p.turn.id);
            if (turns && !inTurn) {
                emit({ type: "turn-boundary" });
                progress = progressForTurn(progress.usage);
            }
            inTurn = true;
            turnId = p.turn.id;
            retrying = compacting = false;
            if (mode === "run" && run.controlTurn) {
                run.controlTurn(threadId, steer);
                emit({ type: "turn-control", threadId, turnId, state: "started" });
            }
            return;
        }
        if (turnId && p?.turnId && p.turnId !== turnId) return;
        if (method === "turn/completed" && (!inTurn || turnId !== p.turn.id)) return;
        if (id === undefined && p?.turnId && !inTurn && method !== "serverRequest/resolved") return;
        // 不改变网络中断等错误的重试策略。一旦原生进程明确报告 413，立即打断本轮重发。
        const failure = method === "error" ? p.error : method === "turn/completed" ? p.turn.error : undefined;
        if (failure && codexRequestTooLarge(failure)) {
            stopping = true;
            if (p.willRetry) interrupt();
            return fail(Error("HTTP 413"));
        }
        if (method === "error") retrying = !!p.willRetry;
        if (["item/started", "item/completed", "item/agentMessage/delta"].includes(method)) {
            retrying = false;
            if (p.item?.type === "contextCompaction") compacting = method === "item/started";
            if (p.item?.type === "userMessage" && p.item.clientId && supplements.has(p.item.clientId) && !echoed.has(p.item.clientId)) {
                echoed.add(p.item.clientId);
                emit({ type: "steer-accepted", messageId: p.item.clientId });
            }
        }
        if (id === undefined && turnId && inTurn && progress.receive(method, p) === false) return;
        if (method === "serverRequest/resolved") {
            inputs.get(p.requestId)?.abort();
            return;
        }
        if (id !== undefined) {
            if (method === "item/tool/requestUserInput" && mode === "run") {
                const parsed = codexQuestionSchema.array().safeParse(p.questions);
                if (!parsed.success || !threadId || p.threadId !== threadId || !turnId || p.turnId !== turnId ||
                    new Set(parsed.data.map(q => q.id)).size !== parsed.data.length) {
                    send({ id, error: { code: -32602, message: "无效的提问请求" } });
                    return;
                }
                const questions = parsed.data;
                const request = new AbortController();
                inputs.set(id, request);
                try {
                    const result = questions.length ? await ask({ type: "questions", questions }, { questions, signal: request.signal }) : { answers: {} };
                    if (!request.signal.aborted && !signal.aborted && !final) send({ id, result });
                } finally { inputs.delete(id); }
                return;
            }
            if (method === "item/tool/call" && mode === "run" && tools.some(t => t.name === p.tool)) {
                if (preview && p.tool !== "list_canvas_tools") {
                    send({ id, result: { success: false, contentItems: [{ type: "inputText", text: "当前仅制定草案，等待用户确认后才能执行。" }] } });
                    return;
                }
                const reply = await ask({ type: "tool", name: p.tool, args: p.arguments, callId: p.callId });
                signal.throwIfAborted();
                if (reply.stop) {
                    stopping = true;
                    await pause();
                }
                send({ id, result: { success: reply.success, contentItems: reply.contentItems } });
                if (reply.stop) { interrupt(); finish(); }
                return;
            }
            if (["item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval"].includes(method)) {
                const permissions = method.includes("permissions");
                const approved = !restricted && !stopping && mode === "run" && (full || await ask({ type: "approval", title: permissions ? "申请额外权限" : p.networkApprovalContext ? "访问网络" : p.command ? "执行命令" : "修改文件",
                    detail: JSON.stringify({ command: p.command, reason: p.reason, target: p.grantRoot, permissions: p.permissions ?? p.additionalPermissions, network: p.networkApprovalContext }, null, 2), directory: p.cwd ?? cwd }));
                signal.throwIfAborted();
                send({ id, result: permissions ? { permissions: approved ? p.permissions : {}, scope: "turn" } : { decision: approved ? "accept" : "decline" } });
                return;
            }
            send({ id, error: { code: -32601, message: "此客户端不支持该操作" } });
        } else if (fallbackPlan && method === "item/completed" && p.item.type === "agentMessage") {
            // A fallback turn can answer with a clarification. Only a complete envelope is a proposal.
            const proposal = /^\s*<proposed_plan>([\s\S]+)<\/proposed_plan>\s*$/.exec(p.item.text)?.[1].trim();
            awaitingPlan = !proposal;
            emit({ type: "text-delta", text: proposal || p.item.text });
        } else if (method === "item/completed" && p.item.type === "plan" && preview === "plan" && p.item.text?.trim()) {
            awaitingPlan = false;
            emit({ type: "message-start", phase: "final_answer" });
            emit({ type: "text-delta", text: p.item.text });
        }
        else if (method === "item/started" && p.item.type === "agentMessage") emit({ type: "message-start", phase: p.item.phase });
        else if ((method === "item/started" || method === "item/completed") && ["commandExecution", "fileChange"].includes(p.item.type)) {
            const item = p.item;
            const command = item.type === "commandExecution";
            const call = { toolName: command ? "codex_command" : "codex_files", toolCallId: item.id };
            if (method === "item/started") {
                emit({ type: "tool-call", ...call, input: command ? {} : { files: item.changes.map((change: { path: string }) => path.basename(change.path)) } });
            } else {
                emit({ type: "tool-result", ...call, output: { ok: item.status === "completed", status: item.status, exitCode: item.exitCode } });
            }
        } else if (!fallbackPlan && method === "item/agentMessage/delta") emit({ type: "text-delta", text: p.delta });
        else if (method === "error" && !p.willRetry) fail(Error(p.error.message));
        else if (method === "turn/completed" && (!turnId || turnId === p.turn.id)) {
            inTurn = false;
            if (mode === "run" && run.controlTurn) {
                run.controlTurn(threadId);
                emit({ type: "turn-control", threadId, turnId, state: "completed" });
            }
            turns++;
            if (stopping) return;
            if (p.turn.status !== "completed" && !(native && goalStatus === "paused")) return fail(Error(p.turn.error?.message || "Codex 执行中断"));
            // An active goal schedules its own next turn, even after a transient idle status.
            if (!native || goalStatus !== "active") finish();
        }
    }
    const lines = createInterface({ input: child.stdout });
    lines.on("line", line => {
        waiting++;
        void receive(line).catch(fail).finally(() => { waiting--; });
    });
    try {
        await rpc("initialize", { clientInfo: { name: "infinite_canvas", version }, capabilities: { experimentalApi: true } });
        send({ method: "initialized" });
        await rpc("account/login/start", { type: "apiKey", apiKey: run.apiKey });
        if (mode === "check") return;
        if (mode === "archive") {
            await rpc("thread/archive", { threadId: binding.nativeThreadId });
            await rm(sessionFile(run.workspace, binding.nativeThreadId!), { force: true });
            return;
        }
        const input = [...run.input];
        if (run.documentContext) input.push({ type: "text", text: run.documentContext });
        if (mode === "run" && run.skillIds?.length) {
            const selected = selectedSkills(await discoverSkills(cwd, home, signal), run.skillIds);
            const list = await rpc("skills/list", { cwds: [cwd], forceReload: true }).catch(() => undefined);
            signal.throwIfAborted();
            input.push(...await skillInputs(selected, list?.data?.[0]?.skills ?? []));
        }
        // Probe read-only methods first. Never retry a possibly accepted turn or mutation.
        const unsupported = (error: Error & { rpcCode?: number }) => {
            if (error.rpcCode === -32601 || error.rpcCode === -32600 && /disabled|unsupported|not supported|unknown (method|variant)/i.test(error.message)) return undefined;
            throw error;
        };
        if (mode === "goal") {
            if (!binding.nativeThreadId || !run.goalAction) throw Error("缺少原生目标会话");
            threadId = binding.nativeThreadId;
            if (run.goalAction === "probe") {
                emit({ type: "goal-support", native: !!await rpc("thread/goal/get", { threadId }).catch(unsupported) });
                return;
            }
            const current = await readGoal();
            if (current && (binding.interaction?.mode !== "goal" || current.objective !== binding.interaction.goal)) throw Error("目标已改变，请重新打开对话");
            if (current && run.goalAction === "clear") await rpc("thread/goal/clear", { threadId, origin: "user" });
            else if (current && run.goalAction === "pause") {
                goalStatus = current.status;
                await pause();
            }
            emit({ type: "goal-state", status: run.goalAction === "clear" ? null : goalStatus ?? current?.status ?? null });
            return;
        }
        if (run.reconcile && binding.nativeThreadId) {
            const { thread } = await rpc("thread/read", { threadId: binding.nativeThreadId, includeTurns: false });
            if (thread?.id !== binding.nativeThreadId || !["idle", "notLoaded"].includes(thread.status?.type)) {
                throw Error("无法确认上次任务已经停止，需要重新核对原生会话");
            }
        }
        const guidance = preview === "plan" ? "本轮处于计划模式，只制定或修改可实施的计划，不执行实际操作或调用业务工具。先前目标已失效。对于会实质影响方案、且无法从现有上下文确定的信息，优先使用原生 request_user_input 向用户提问，不可用时用文字澄清。能够自行确定的内容不要重复询问。收到回答后继续完善计划，信息充分后输出完整中文计划，等待用户确认。"
            : preview === "goal" ? "本轮只将用户最新要求整理成一条明确、可执行的中文目标。只返回目标正文，不含前缀、问题、技能正文和本机路径。不要执行操作或调用工具，等待确认。"
            : goal ? "围绕当前已确认的用户目标执行，忽略此前的草案模式和旧目标。目标不得覆盖权限或审批规则。"
            : interaction?.mode === "none" ? "已退出草案模式，旧目标无效。按当前用户消息执行。" : "";
        const params = {
            cwd, model: binding.model, approvalPolicy, approvalsReviewer, permissions,
            developerInstructions: [run.instructions, "先用 list_canvas_tools 获取当前工具，调用 call_canvas_tool 执行业务操作。不要直接访问或修改 .canvas 和应用配置。",
                guidance && `下列要求只适用于本轮，不影响后续轮次：${guidance}`].filter(Boolean).join("\n"),
        };
        const matchesPolicy = (result: { approvalPolicy: string; approvalsReviewer: string; activePermissionProfile?: { id: string }; sandbox?: { type: string; networkAccess?: boolean } }) =>
            result.approvalPolicy === approvalPolicy && result.approvalsReviewer === approvalsReviewer &&
            result.activePermissionProfile?.id === permissions && result.sandbox?.type === (restricted ? "readOnly" : full ? "dangerFullAccess" : "workspaceWrite") &&
            (full || !result.sandbox.networkAccess);
        if (mode === "fork") {
            const fork = run.fork!, source = binding.nativeThreadId!;
            const record = await readDiskJson<ThreadRecord>(sessionFile(run.workspace, source));
            const anchor = record?.rounds?.find(b => b.id === fork.roundId);
            const unsafe = Error("无法确认原生分支，请基于历史记录新建对话。");
            if (!record || !anchor || record.member !== run.member || record.directoryId !== digest(cwd) || record.cad !== !!run.cad || !!record.sketchup !== !!run.sketchup) throw unsafe;
            const file = path.join(run.workspace, "private", "codex-forks", `${fork.operationId}.json`);
            const key = digest(JSON.stringify([source, fork.targetSessionId, fork.roundId, fork.position, binding.groupId]));
            const existing = await readDiskJson<{ key: string; ready?: string }>(file);
            const deliver = (id: string) => emit({ type: "binding", binding: { ...binding, interaction: undefined, nativeThreadId: id, directoryId: digest(cwd) } });
            if (existing) {
                if (existing.key !== key || !existing.ready || !await ownsThread(run.workspace, { ...binding, nativeThreadId: existing.ready }, fork.targetSessionId)) throw unsafe;
                return deliver(existing.ready);
            }
            const history = (await rpc("thread/read", { threadId: source, includeTurns: true })).thread;
            if (history.id !== source || !["idle", "notLoaded"].includes(history.status.type) || history.cwd !== cwd) throw unsafe;
            const ids: string[] = history.turns.map((turn: { id: string }) => turn.id);
            const first = ids.indexOf(anchor.first), last = ids.indexOf(anchor.last);
            if (first < 0 || last < first || history.turns.slice(first, last + 1).some((t: { status: string }) => t.status !== "completed")) throw unsafe;
            const before = fork.position === "before";
            const inherited = ids.slice(0, before ? first : last + 1);
            await writeDiskJson(file, { key, state: "pending" });
            const result = await rpc("thread/fork", { ...params, threadId: source, deferGoalContinuation: true,
                ...(before ? { beforeTurnId: anchor.first } : { lastTurnId: anchor.last }) });
            const branch = result.thread;
            threadId = branch.id;
            if (!threadId || threadId === source || !branch.path || branch.path === record.path || await readDiskJson(sessionFile(run.workspace, threadId))) throw unsafe;
            run.claimThread?.(threadId);
            await writeDiskJson(file, { key, orphan: threadId });
            if (result.model !== binding.model || result.cwd !== cwd || branch.cwd !== cwd || !matchesPolicy(result) ||
                branch.status.type !== "idle" || JSON.stringify(branch.turns.map((t: { id: string }) => t.id)) !== JSON.stringify(inherited)) throw unsafe;
            if (await readGoal()) await rpc("thread/goal/clear", { threadId, origin: "user" });
            const checked = (await rpc("thread/read", { threadId, includeTurns: false })).thread;
            if (await readGoal() !== null || checked.id !== threadId || checked.status.type !== "idle" || seenTurns.size || signal.aborted) throw unsafe;
            await writeDiskJson(sessionFile(run.workspace, threadId), { ...record, sessionId: fork.targetSessionId, path: branch.path,
                member: run.member?.startsWith("session:") ? `session:${fork.targetSessionId}` : run.member,
                rounds: record.rounds.filter(r => inherited.includes(r.first) && inherited.includes(r.last)) });
            if (seenTurns.size || signal.aborted) throw unsafe;
            await writeDiskJson(file, { key, ready: threadId });
            return deliver(threadId);
        }
        const openThread = () => binding.nativeThreadId
            ? rpc("thread/resume", { ...params, approvalsReviewer, threadId: binding.nativeThreadId })
            : rpc("thread/start", { ...params, approvalsReviewer, allowProviderModelFallback: false, ephemeral: mode === "test", dynamicTools: mode === "test" ? [] : tools });
        const manualReview = () => {
            approvalsReviewer = "user";
            emit({ type: "manual-review" });
        };
        const response = await openThread().catch(error => {
            // 只在启动参数明确不受支持、尚未执行回合时回退。审核失败或拒绝不能改成人工重发。
            if (approvalsReviewer !== "auto_review" || ![-32602, -32600].includes(error.rpcCode) ||
                !/auto_review|approvals.?reviewer|automatic approvals/i.test(error.message)) throw error;
            manualReview();
            return openThread();
        });
        if (approvalsReviewer === "auto_review" && response.approvalsReviewer === "user") manualReview();
        if (!matchesPolicy(response)) throw Error("Codex 实际权限与当前会话设置不符，本轮已停止。");
        threadId = response.thread.id;
        if (response.model !== binding.model) throw Error("Codex 未使用指定模型");
        if (!binding.nativeThreadId && mode === "run") {
            run.claimThread?.(threadId);
            await writeDiskJson(sessionFile(run.workspace, threadId), { sessionId: run.sessionId, groupId: binding.groupId, model: binding.model, path: response.thread.path, directoryId: digest(cwd), member: run.member, cad: !!run.cad, sketchup: run.sketchup, rounds: [] });
        }
        signal.throwIfAborted();
        const directoryId = digest(cwd);
        emit({ type: "binding", binding: { ...binding, nativeThreadId: threadId, directoryId }, changed: Boolean(binding.directoryId && binding.directoryId !== directoryId) });
        if (mode === "compact") await rpc("thread/compact/start", { threadId });
        else {
            const goals = native || interaction?.mode === "none" ? await rpc("thread/goal/get", { threadId }).catch(unsupported) : undefined;
            if (goals?.goal && interaction?.mode === "none") await rpc("thread/goal/clear", { threadId, origin: "user" });
            if (native) {
                if (!goals) throw Error("当前环境无法持续执行，请重新确认目标");
                if (run.resumeGoal && (!goals.goal || goals.goal.objective !== goal || goals.goal.status === "complete")) {
                    throw Error("原生目标已完成、失效或改变，请重新核对目标");
                }
                if (run.resumeGoal && goals.goal.status === "active") {
                    // Reconcile a lost response before resuming. Never start a second writer.
                    await rpc("thread/goal/set", { threadId, status: "paused", origin: "user" });
                }
                if (goals.goal && run.adoptGoal) await rpc("thread/goal/clear", { threadId, origin: "user" });
                const context = [run.goalResult, run.documentContext].filter(Boolean).join("\n");
                if (context) await rpc("thread/inject_items", { threadId, items: [{
                    type: "message", role: "user", content: [{ type: "input_text", text: context }],
                }] });
                // Setting an active goal on an idle thread starts the turn. Never also call turn/start.
                signal.throwIfAborted();
                const result = await rpc("thread/goal/set", { threadId, objective: run.adoptGoal ? goal : undefined, status: "active", origin: "user" });
                updateGoal(result.goal.status);
                run.controlGoal?.(async action => action === "pause" ? pause() : goalStatus);
                if (goalStatus !== "active" && !inTurn) finish();
            } else {
                // Some resumed threads retain the first developer message instead of the new one.
                if ((run.cad || run.sketchup) && binding.nativeThreadId && !preview) {
                    input.push({ type: "text", text: `当前原生工具规则（替代旧文件、取景及失败处理说明）：${nativeFilePrompt}${run.sketchup ? sketchupFramingPrompt : ""}` });
                }
                if (guidance && binding.nativeThreadId) input.push({ type: "text", text: guidance });
                if (goal && activating) input.push({ type: "text", text: `当前目标：${goal}` });
                const effort = run.effort === "auto" ? undefined : run.effort;
                const preset = preview === "plan" ? "plan" : "default";
                const modes = interaction ? await rpc("collaborationMode/list", {}).catch(unsupported) : undefined;
                const collaborationMode = modes?.data?.some((item: { mode: string }) => item.mode === preset)
                    ? { mode: preset, settings: { model: binding.model, reasoning_effort: effort, developer_instructions: null } } : undefined;
                fallbackPlan = preview === "plan" && !collaborationMode;
                if (fallbackPlan) input.push({ type: "text", text: "只读拟稿：正式计划必须完整包在 <proposed_plan> 和 </proposed_plan> 之间。澄清问题直接用文字提问，不加标签。" });
                const prior = run.roundId && binding.nativeThreadId ? await readDiskJson<ThreadRecord>(sessionFile(run.workspace, threadId)) : undefined;
                const clientUserMessageId = prior?.rounds?.some(r => r.id === run.roundId) ? undefined : run.roundId;
                const started = await rpc("turn/start", { threadId, cwd, clientUserMessageId, permissions, approvalPolicy, approvalsReviewer, input, effort, collaborationMode });
                if (!seenTurns.size) turnId = started.turn.id;
            }
        }
        const failure = await ended;
        if (failure) throw failure;
        await Promise.all(supplements.values());
        if (mode === "run" && run.roundId && seenTurns.size) {
            const file = sessionFile(run.workspace, threadId);
            const record = await readDiskJson<ThreadRecord>(file);
            if (record) {
                const ids = [...seenTurns];
                const rounds = record.rounds ?? [];
                const previous = rounds.at(-1);
                if (previous?.id === run.roundId) previous.last = ids[ids.length - 1];
                else rounds.push({ id: run.roundId, first: ids[0], last: ids[ids.length - 1] });
                await writeDiskJson(file, { ...record, rounds, member: run.member, cad: !!run.cad, sketchup: run.sketchup, directoryId: digest(cwd) });
            }
        }
        // Native plan turns can end with a clarification rather than a proposed plan.
        if (awaitingPlan) emit({ type: "clarification" });
    } finally {
        final = true;
        run.controlTurn?.(threadId);
        for (const request of pending.values()) request.reject(Error("Codex 已结束"));
        signal.removeEventListener("abort", abort);
        lines.close();
        const exited = new Promise<void>(resolve => {
            if (child.exitCode != null || child.signalCode || !child.pid) resolve();
            else child.once("exit", () => resolve());
        });
        child.stdin.end();
        if (signal.aborted || stopping || inTurn) child.kill();
        await exited;
    }
}
