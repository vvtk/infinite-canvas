import { discoverSkills, selectedSkills, skillInputs } from "./skills.js";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { executable, root, runtime } from "./install.js";
import { readDiskJson, writeDiskJson } from "../storage/records.js";
import { version } from "./packages.js";
import type { CodexBinding } from "@infinite-canvas/shared/agent-runtime";

export const digest = (id: string) => createHash("sha256").update(id).digest("hex");
export type Run = {
    cad?: boolean; sessionId?: string; binding: CodexBinding; cwd: string; workspace: string; apiKey: string; baseUrl: string;
    signal: AbortSignal; instructions: string; input: unknown[]; skillIds?: string[]; effort?: string;
    mode: "run" | "check" | "archive" | "compact" | "test";
    emit(event: unknown): void; ask(event: unknown): Promise<any>;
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
function sessionFile(workspace: string, threadId: string) {
    return path.join(workspace, "private", "codex-threads", `${digest(threadId)}.json`);
}
export async function ownsThread(workspace: string, binding: CodexBinding, sessionId: string) {
    if (!binding.nativeThreadId) return false;
    const record = await readDiskJson<{ sessionId: string; groupId: string; model: string; path?: string }>(sessionFile(workspace, binding.nativeThreadId));
    if (!record || record.sessionId !== sessionId || record.groupId !== binding.groupId) return false;
    return !record.path || await stat(record.path).then(file => file.isFile(), () => false);
}
export async function runCodex(run: Run) {
    const { binding, signal, cwd, mode, emit, ask } = run;
    if (binding.nativeThreadId && !await ownsThread(run.workspace, binding, run.sessionId!)) throw Error("本机缺少原生会话，请基于记录新建对话");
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
    const settingsForRun = run.cad ? [
        'permissions.canvas.filesystem={ ":workspace_roots"="read" }', 'approval_policy="never"',
        ...["shell_tool", "unified_exec", "computer_use", "browser_use", "view_image", "plugins", "code_mode", "multi_agent"].map(key => `features.${key}=false`),
    ] : [files];
    const child = spawn(executable, ["app-server", "-c", 'default_permissions="canvas"', ...settingsForRun.flatMap(value => ["-c", value])], {
        cwd: home, windowsHide: true, env: { ...env, CODEX_HOME: home, PATH: `${path.join(runtime, "codex-path")}${path.delimiter}${process.env.PATH}` },
    });
    child.stderr.resume();
    let id = 0, threadId = "", turnId = "", final = false;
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
        if (signal.aborted || !child.stdin.writable) return reject(Error("Codex 已停止"));
        pending.set(++id, { resolve, reject });
        send({ id, method, params });
    });
    const interrupt = () => {
        if (threadId && turnId) send({ id: ++id, method: "turn/interrupt", params: { threadId, turnId } });
    };
    const abort = () => { interrupt(); fail(Error("已停止")); };
    signal.addEventListener("abort", abort, { once: true });
    async function receive(line: string) {
        if (signal.aborted || final) return;
        const { id, method, params: p, error, result } = JSON.parse(line);
        if (!method) {
            const request = pending.get(id);
            pending.delete(id);
            if (error) request?.reject(Error(error.message)); else request?.resolve(result);
            return;
        }
        if (p?.threadId && p.threadId !== threadId) return;
        if (turnId && p?.turnId && p.turnId !== turnId) return;
        if (id !== undefined) {
            if (method === "item/tool/call" && mode === "run" && tools.some(t => t.name === p.tool)) {
                const reply = await ask({ type: "tool", name: p.tool, args: p.arguments, callId: p.callId });
                signal.throwIfAborted();
                send({ id, result: { success: reply.success, contentItems: reply.contentItems } });
                if (reply.stop) { interrupt(); finish(); }
                return;
            }
            if (["item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval"].includes(method)) {
                const permissions = method.includes("permissions");
                const approved = !run.cad && mode === "run" && await ask({ type: "approval", title: permissions ? "申请额外权限" : p.networkApprovalContext ? "访问网络" : p.command ? "执行命令" : "修改文件",
                    detail: JSON.stringify({ command: p.command, reason: p.reason, target: p.grantRoot, permissions: p.permissions ?? p.additionalPermissions, network: p.networkApprovalContext }, null, 2), directory: p.cwd ?? cwd });
                signal.throwIfAborted();
                send({ id, result: permissions ? { permissions: approved ? p.permissions : {}, scope: "turn" } : { decision: approved ? "accept" : "decline" } });
                return;
            }
            send({ id, error: { code: -32601, message: "此客户端不支持该操作" } });
        } else if (method === "turn/started") turnId = p.turn.id;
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
        } else if (method === "item/agentMessage/delta") emit({ type: "text-delta", text: p.delta });
        else if (method === "item/reasoning/summaryTextDelta") emit({ type: "reasoning-delta", text: p.delta });
        else if (method === "thread/tokenUsage/updated" && turnId && p.turnId === turnId) emit({ type: "usage", usage: p.tokenUsage.last, total: p.tokenUsage.total.totalTokens });
        else if (method === "error" && !p.willRetry) fail(Error(p.error.message));
        else if (method === "turn/completed" && (!turnId || turnId === p.turn.id)) {
            finish(p.turn.status === "completed" ? undefined : Error(p.turn.error?.message || "Codex 执行中断"));
        }
    }
    const lines = createInterface({ input: child.stdout });
    lines.on("line", line => { void receive(line).catch(fail); });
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
        if (mode === "run" && run.skillIds?.length) {
            const selected = selectedSkills(await discoverSkills(cwd, home, signal), run.skillIds);
            const list = await rpc("skills/list", { cwds: [cwd], forceReload: true }).catch(() => undefined);
            signal.throwIfAborted();
            input.push(...await skillInputs(selected, list?.data?.[0]?.skills ?? []));
        }
        const params = { cwd, model: binding.model, approvalPolicy: run.cad ? "never" : "on-request", permissions: "canvas", developerInstructions: `${run.instructions}\n先用 list_canvas_tools 获取当前工具，调用 call_canvas_tool 执行业务操作。不要直接访问或修改 .canvas 和应用配置。` };
        const response = binding.nativeThreadId
            ? await rpc("thread/resume", { ...params, threadId: binding.nativeThreadId })
            : await rpc("thread/start", { ...params, allowProviderModelFallback: false, ephemeral: mode === "test", dynamicTools: mode === "test" ? [] : tools });
        threadId = response.thread.id;
        if (response.model !== binding.model) throw Error("Codex 未使用指定模型");
        if (!binding.nativeThreadId && mode === "run") {
            await writeDiskJson(sessionFile(run.workspace, threadId), { sessionId: run.sessionId, groupId: binding.groupId, model: binding.model, path: response.thread.path });
        }
        signal.throwIfAborted();
        const directoryId = digest(cwd);
        emit({ type: "binding", binding: { ...binding, nativeThreadId: threadId, directoryId }, changed: Boolean(binding.directoryId && binding.directoryId !== directoryId) });
        if (mode === "compact") await rpc("thread/compact/start", { threadId });
        else {
            const started = await rpc("turn/start", { threadId, cwd, permissions: "canvas", input, effort: run.effort === "auto" ? undefined : run.effort });
            turnId = started.turn.id;
        }
        const failure = await ended;
        if (failure) throw failure;
    } finally {
        final = true;
        signal.removeEventListener("abort", abort);
        lines.close();
        child.stdin.end();
        if (signal.aborted) child.kill();
    }
}
