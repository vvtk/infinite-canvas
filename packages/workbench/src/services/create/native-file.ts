import { nativeFileMode } from "@infinite-canvas/shared/agent-runtime";
import { LocalAgentError } from "../agent/local";
import { beginProjectRun } from "@workbench/stores/use-creative-project-store";
import { saveAgentThread, useThreads, type CreateAgentThread } from "./agent-logs";
import { cadConnected, cadLease } from "./autocad";
import { sketchupLease, sketchupStatus } from "./sketchup";

export async function connectNativeFile(thread: CreateAgentThread, signal: AbortSignal, blank?: boolean, resume = false) {
    const { id, cad, sketchup } = thread;
    const mode = nativeFileMode(thread);
    const file = cad ?? sketchup;
    if (!mode || !!file !== (blank === undefined)) throw new LocalAgentError("请核对当前对话的工作副本。");
    const lease = await (mode === "cad" ? cadLease : sketchupLease)(id, signal);
    try {
        const reply = file ? await lease.request(resume && mode === "cad" ? "resume" : "begin", cad ? { drawing: file.id } : { model: file.id })
            : await lease.request("prepare", { blank });
        signal.throwIfAborted();
        if (reply.cancelled) throw new LocalAgentError("已取消选择文件，本轮未创建工作副本。");
        const opened = "drawing" in reply ? reply.drawing : "model" in reply ? reply.model : undefined;
        if (!opened || file && opened.id !== file.id) throw new LocalAgentError("无法确认工作副本，请检查本机连接。");
        if (mode === "cad") cadConnected(id, true);
        else sketchupStatus(id, "已连接");
        return { lease, file: opened, note: reply.note, screenshot: "screenshot" in reply && !!reply.screenshot };
    } catch (error) {
        lease.close();
        if (mode === "cad") cadConnected(id, false);
        else sketchupStatus(id, error instanceof Error && error.message.includes("待核实") ? "待核实" : "连接异常");
        throw error;
    }
}

export function bindNativeFile(thread: CreateAgentThread, { file, note }: Awaited<ReturnType<typeof connectNativeFile>>): CreateAgentThread {
    const now = Date.now();
    if (!thread.pendingFile || thread.cad || thread.sketchup) throw new LocalAgentError("当前对话已变更，请核对工作副本。");
    return { ...thread, [thread.pendingFile]: file, pendingFile: undefined, updatedAt: now,
        items: note ? [...thread.items, { id: crypto.randomUUID(), role: "notice", text: note, createdAt: now }] : thread.items };
}

export async function choosePendingFile(thread: CreateAgentThread, blank: boolean, signal: AbortSignal) {
    const release = beginProjectRun(`session:${thread.id}`);
    let opened: Awaited<ReturnType<typeof connectNativeFile>> | undefined;
    try {
        opened = await connectNativeFile(thread, signal, blank);
        const current = useThreads.getState().threads.find(t => t.id === thread.id);
        if (!current || current.pendingFile !== thread.pendingFile) throw new LocalAgentError("当前对话已变更，请核对工作副本。");
        const next = bindNativeFile(current, opened);
        await saveAgentThread(next);
        useThreads.setState(s => ({ threads: [next, ...s.threads.filter(t => t.id !== next.id)] }));
    } finally { opened?.lease.close(); release(); }
}
