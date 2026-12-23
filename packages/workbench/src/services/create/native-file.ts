import { nativeFileMode } from "@infinite-canvas/shared/agent-runtime";
import { LocalAgentError } from "../agent/local";
import { beginProjectRun } from "@workbench/stores/use-creative-project-store";
import { saveAgentThread, useThreads, type CreateAgentThread } from "./agent-logs";
import { nativeErrorStatus } from "./native-lease";
import { cadStatus, cadLease } from "./autocad";
import { sketchupLease, sketchupStatus } from "./sketchup";

export const nativeAttempts = 3;

export async function nativeRetry<T>(signal: AbortSignal, perform: (attempt: number) => Promise<T>) {
    for (let attempt = 1; ; attempt++) {
        signal.throwIfAborted();
        try { return await perform(attempt); }
        catch (error) {
            signal.throwIfAborted();
            if (!(error instanceof LocalAgentError) || !error.retryable || error.outcome === "unknown") throw error;
            if (attempt === nativeAttempts) {
                error.message = `已尝试 ${attempt} 次，请检查原生软件和工作副本后重新连接。${error.message}`;
                throw error;
            }
        }
    }
}

// 已处于工具恢复循环时只建立一次连接，避免每次重连再嵌套三次尝试。
export function connectNativeFile(thread: CreateAgentThread, signal: AbortSignal, blank?: boolean, recoveryAttempt?: number) {
    if (blank !== undefined || recoveryAttempt) return openNativeFile(thread, signal, blank, recoveryAttempt ?? 1);
    return nativeRetry(signal, attempt => openNativeFile(thread, signal, undefined, attempt));
}

async function openNativeFile(thread: CreateAgentThread, signal: AbortSignal, blank: boolean | undefined, attempt: number) {
    const { id, cad, sketchup } = thread;
    const mode = nativeFileMode(thread);
    const file = cad ?? sketchup;
    if (!mode || !!file !== (blank === undefined)) throw new LocalAgentError("请核对当前对话的工作副本。");
    let lease: Awaited<ReturnType<typeof cadLease | typeof sketchupLease>> | undefined;
    try {
        const recovering = attempt > 1 ? `正在恢复连接（${attempt}/${nativeAttempts}）` : undefined;
        const status = mode === "cad" ? cadStatus : sketchupStatus;
        status(id, recovering ?? "正在检查工作副本");
        lease = mode === "cad" ? await cadLease(id, signal) : await sketchupLease(id, signal, text => status(id, recovering ?? text));
        status(id, recovering ?? "正在连接");
        const reply = file ? await lease.request("begin", { attempt, ...cad ? { drawing: file.id } : { model: file.id } })
            : await lease.request("prepare", { blank });
        signal.throwIfAborted();
        if (reply.cancelled) throw Object.assign(new LocalAgentError("已取消选择文件，本轮未创建工作副本。"), { code: "cancelled" });
        const opened = "drawing" in reply ? reply.drawing : "model" in reply ? reply.model : undefined;
        if (!opened || file && opened.id !== file.id) throw new LocalAgentError("无法确认工作副本，请检查本机连接。");
        status(id, "已连接");
        return { lease, bound: file ? thread : { ...thread, [mode]: opened, pendingFile: undefined }, file: opened, note: reply.note, screenshot: "screenshot" in reply && !!reply.screenshot };
    } catch (error) {
        lease?.close();
        (mode === "cad" ? cadStatus : sketchupStatus)(id, signal.aborted ? "已取消" : nativeErrorStatus(error));
        signal.throwIfAborted();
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
