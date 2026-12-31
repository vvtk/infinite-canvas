import { tool, zodSchema, type ToolSet } from "ai";
import { z } from "zod";
import type { AgentRun } from "@workbench/stores/use-agent-runs";
import type { CreateAgentThread } from "@workbench/services/create/agent-logs";
import { connectNativeFile } from "@workbench/services/create/native-file";
import { LocalAgentError } from "@workbench/services/agent/local";
import type { NativeIntent } from "@workbench/services/create/native-lease";

// 需要用户介入时，本轮后续工具不能绕过暂停重新弹窗或自动保存。
const pauseRound = (error?: LocalAgentError) => ["cancelled", "rejected", "automation", "accessibility", "architecture", "dialog", "applescript", "lisp_load", "focus",
    "open_rejected", "awaiting_target_activation", "instance_changed", "wrong_document", "read_only"].includes(error?.code ?? "");

type Connection = Awaited<ReturnType<typeof connectNativeFile>>;
export async function nativeFileTools(run: AgentRun, thread: CreateAgentThread, bind: (connection: Connection) => Promise<void>, intent?: NativeIntent) {
    // 引擎可能在选文件或排队期间先结束，此时还没有可关闭的工作副本。
    const lifetime = new AbortController();
    const signal = AbortSignal.any([run.controller.signal, lifetime.signal]);
    const tools: ToolSet = {};
    let current: Connection | undefined;
    let bound = thread;
    let preparing: Promise<Connection> | undefined;
    let error: LocalAgentError | undefined;
    async function connect(choice: NativeIntent, attempt?: number) {
        run.status("排队中");
        const connection = await connectNativeFile(bound, signal, choice, attempt, await run.permission === "full");
        try {
            if (bound.pendingFile) {
                await bind(connection);
                bound = connection.bound;
            }
            signal.throwIfAborted();
            current = connection;
            error = undefined;
            run.status("运行中");
            return connection;
        } catch (cause) { connection.lease.close(); throw cause; }
    }
    async function ensure(choice: NativeIntent = {}, attempt?: number) {
        if (current) return current;
        if (error && pauseRound(error)) throw error;
        preparing ??= connect({ source: intent?.source ?? choice.source, existing: intent?.existing ?? choice.existing }, attempt)
            .catch(cause => {
                signal.throwIfAborted();
                error = cause instanceof LocalAgentError ? cause : new LocalAgentError("工作副本准备或保存失败。");
                throw error;
            }).finally(() => { preparing = undefined; });
        return preparing;
    }
    function problem() {
        return { ok: false as const, stop: pauseRound(error), error: error?.message ?? "工作副本准备失败。" };
    }
    async function reconnect(attempt: number) {
        current?.lease.close();
        current = undefined;
        return ensure({}, attempt);
    }
    if (thread.pendingFile) tools.prepare_working_file = tool({
        description: "按需准备工作副本。auto 优先复制当前文件，缺少时新建；需要现有文件传 existing=true，缺少时自动选择。blank 从零新建，pick 另选。已绑定则复用。",
        inputSchema: zodSchema(z.object({ source: z.enum(["auto", "blank", "pick"]), existing: z.boolean().optional() }).strict()),
        async execute(choice) {
            try {
                const connection = await ensure(choice);
                return { ok: true, name: connection.file.name, note: connection.note, screenshot: connection.screenshot };
            } catch { signal.throwIfAborted(); return problem(); }
        },
    });
    return {
        tools, get current() { return current; }, ensure, problem, reconnect,
        close() { lifetime.abort(); current?.lease.close(); },
        check() { return error?.message; },
    };
}
export type NativeFileTools = Awaited<ReturnType<typeof nativeFileTools>>;

// 普通错误交回模型修正，只在回合收尾时汇总尚未解决的步骤。取消不能被后续并发调用绕过。
export function nativeRoundIssues(connection: NativeFileTools) {
    const errors = new Map<string, string>();
    let cancelled: string | undefined;
    return {
        get cancelled() { return cancelled; },
        fail(op: string, cause: unknown) {
            const error = cause instanceof LocalAgentError ? cause : new LocalAgentError("操作未完成，请检查工作副本和交付状态。");
            if (error.code === "vision" || pauseRound(error)) cancelled = error.message;
            else errors.set(op, error.message);
            return { ok: false as const, ...(cancelled && { stop: true }), error: error.message,
                correctable: error.code === "parameters" || error.code === "script", outcome: error.outcome };
        },
        success(op: string, pending?: boolean) {
            errors.delete(op);
            if (connection.current && pending !== undefined) connection.current.pending = pending;
        },
        get canSave() { return !cancelled && !errors.has("save") && !connection.current?.pending && !connection.check(); },
        finish() {
            return cancelled ?? connection.check() ?? ([...errors.values()].join("；") || (connection.current?.pending ? "部分操作未确认，请核对当前状态，不要重复修改。" : undefined));
        },
    };
}
