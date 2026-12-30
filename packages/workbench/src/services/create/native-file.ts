import { nativeFileMode } from "@infinite-canvas/shared/agent-runtime";
import { LocalAgentError } from "../agent/local";
import { beginProjectRun } from "@workbench/stores/use-creative-project-store";
import { saveAgentThread, useThreads, type CreateAgentThread } from "./agent-logs";
import { nativeAttempts, nativeRetry, nativeErrorStatus, type NativeIntent } from "./native-lease";
import { cadStatus, cadLease, useCadConnections } from "./autocad";
import { sketchupLease, sketchupStatus, useSketchupConnections } from "./sketchup";

export { nativeRetry } from "./native-lease";

// 已处于工具恢复循环时只建立一次连接，避免每次重连再嵌套三次尝试。
export function connectNativeFile(thread: CreateAgentThread, signal: AbortSignal, intent: NativeIntent = {}, recoveryAttempt?: number, allowInstall = false) {
    const operationId = crypto.randomUUID();
    const open = (attempt: number) => openNativeFile(thread, signal, intent, attempt, operationId, allowInstall);
    return recoveryAttempt ? open(recoveryAttempt) : nativeRetry(signal, open);
}

async function openNativeFile(thread: CreateAgentThread, signal: AbortSignal, intent: NativeIntent, attempt: number, operationId: string, allowInstall: boolean) {
    const { id, cad, sketchup } = thread;
    const mode = nativeFileMode(thread);
    const file = cad ?? sketchup;
    if (!mode) throw new LocalAgentError("请核对当前对话的工作副本。");
    let lease: Awaited<ReturnType<typeof cadLease | typeof sketchupLease>> | undefined;
    try {
        const recovering = attempt > 1 ? `正在恢复连接（${attempt}/${nativeAttempts}）` : undefined;
        const status = mode === "cad" ? cadStatus : sketchupStatus;
        status(id, recovering ?? "正在检查工作副本");
        const progress = (text: string) => status(id, recovering ? `${recovering}：${text}` : text);
        lease = mode === "cad" ? await cadLease(id, signal, progress) : await sketchupLease(id, signal, progress);
        status(id, recovering ?? "正在连接");
        const reply = file ? await lease.request("begin", { allowInstall, attempt, operationId, ...cad ? { drawing: file.id } : { model: file.id } })
            : await lease.request("prepare", { allowInstall, source: intent.source ?? "auto", existing: intent.existing, origin: thread.pendingOrigin, operationId, attempt });
        signal.throwIfAborted();
        if (reply.cancelled) throw Object.assign(new LocalAgentError("已取消选择文件，本轮未创建工作副本。"), { code: "cancelled" });
        const opened = "drawing" in reply ? reply.drawing : "model" in reply ? reply.model : undefined;
        if (!opened || file && opened.id !== file.id) throw new LocalAgentError("无法确认工作副本，请检查本机连接。");
        status(id, reply.pending ? "部分操作未确认" : recovering ? "已恢复，继续执行" : "已连接");
        const release = lease.close;
        lease.close = () => {
            release();
            const state = (mode === "cad" ? useCadConnections : useSketchupConnections).getState()[id];
            if (state === "已连接" || state === "已恢复，继续执行") status(id, "工作副本就绪");
        };
        return { lease, allowInstall, pending: !!reply.pending, bound: file ? thread : { ...thread, [mode]: opened, pendingFile: undefined, pendingOrigin: undefined }, file: opened, note: reply.note, screenshot: "screenshot" in reply && !!reply.screenshot };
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
    return { ...thread, [thread.pendingFile]: file, pendingFile: undefined, pendingOrigin: undefined, updatedAt: now,
        items: note ? [...thread.items, { id: crypto.randomUUID(), role: "notice", text: note, createdAt: now }] : thread.items };
}

export async function choosePendingFile(thread: CreateAgentThread, blank: boolean | undefined, signal: AbortSignal) {
    const release = beginProjectRun(`session:${thread.id}`);
    let opened: Awaited<ReturnType<typeof connectNativeFile>> | undefined;
    try {
        opened = await connectNativeFile(thread, signal, { source: blank === undefined ? "auto" : blank ? "blank" : "pick" });
        const current = useThreads.getState().threads.find(t => t.id === thread.id);
        if (!current || current.pendingFile !== thread.pendingFile) throw new LocalAgentError("当前对话已变更，请核对工作副本。");
        const next = bindNativeFile(current, opened);
        await saveAgentThread(next);
        useThreads.setState(s => ({ threads: [next, ...s.threads.filter(t => t.id !== next.id)] }));
    } finally { opened?.lease.close(); release(); }
}
