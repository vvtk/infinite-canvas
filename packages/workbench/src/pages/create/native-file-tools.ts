import { tool, zodSchema, type ToolSet } from "ai";
import { z } from "zod";
import type { AgentRun } from "@workbench/stores/use-agent-runs";
import type { CreateAgentThread } from "@workbench/services/create/agent-logs";
import { connectNativeFile } from "@workbench/services/create/native-file";
import { LocalAgentError } from "@workbench/services/agent/local";

type Connection = Awaited<ReturnType<typeof connectNativeFile>>;
export async function nativeFileTools(run: AgentRun, thread: CreateAgentThread, bind: (connection: Connection) => Promise<void>) {
    // 引擎可能在选文件或排队期间先结束，此时还没有可关闭的工作副本。
    const lifetime = new AbortController();
    const signal = AbortSignal.any([run.controller.signal, lifetime.signal]);
    const tools: ToolSet = {};
    let current: Connection | undefined;
    let bound = thread;
    let attempted = false;
    let failure: LocalAgentError | undefined;
    async function connect(blank?: boolean) {
        run.status("排队中");
        const connection = await connectNativeFile(thread, signal, blank);
        try {
            if (blank !== undefined) {
                await bind(connection);
                bound = { ...thread, [thread.pendingFile!]: connection.file, pendingFile: undefined };
            }
            signal.throwIfAborted();
            current = connection;
            run.status("运行中");
            return { ok: true, name: connection.file.name, note: connection.note, screenshot: connection.screenshot };
        } catch (error) { connection.lease.close(); throw error; }
    }
    async function reconnect(attempt: number) {
        const previous = current;
        current = undefined;
        previous?.lease.close();
        run.status("排队中");
        const connection = await connectNativeFile(bound, signal, undefined, attempt);
        current = connection;
        run.status("运行中");
        return connection;
    }
    if (!thread.pendingFile) await connect();
    else tools.prepare_working_file = tool({
        description: "为本对话准备唯一工作副本。blank 从零新建；pick 弹窗让用户选择已有文件。必须单独调用，成功后才能检查或编辑。",
        inputSchema: zodSchema(z.object({ source: z.enum(["blank", "pick"]) }).strict()),
        async execute({ source }) {
            if (attempted) return { ok: false, error: "已请求准备工作副本，不得重复或切换文件。" };
            attempted = true;
            try { return await connect(source === "blank"); }
            catch (error) {
                signal.throwIfAborted();
                failure = error instanceof LocalAgentError ? error : new LocalAgentError("无法准备或保存工作副本，请核实后重试。");
                return { ok: false, stop: true, error: failure.message };
            }
        },
    });
    return {
        tools, get current() { return current; },
        reconnect,
        close() { lifetime.abort(); current?.lease.close(); },
        check() { if (failure) throw failure; },
    };
}
export type NativeFileTools = Awaited<ReturnType<typeof nativeFileTools>>;
