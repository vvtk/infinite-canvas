import { create } from "zustand";
import type { CanvasSession } from "./canvas-session";

type Entry = { session: CanvasSession; target?: HTMLElement; references: number };
export const useLiveCanvases = create<{ entries: Map<string, Entry> }>(() => ({ entries: new Map() }));
export const liveCanvas = (id: string) => useLiveCanvases.getState().entries.get(id)?.session;

// 页面和正在执行的任务共享同一个文档，最后一个使用者退出时才关闭。
export function registerCanvas(session: CanvasSession, dispose: () => void) {
    const entry = { session, references: 0 };
    const id = session.projectId;
    const remove = () => {
        if (liveCanvas(id) !== session) return;
        const entries = new Map(useLiveCanvases.getState().entries);
        entries.delete(id);
        useLiveCanvases.setState({ entries });
        dispose();
    };
    session.signal.addEventListener("abort", remove, { once: true });
    useLiveCanvases.setState(s => ({ entries: new Map(s.entries).set(id, entry) }));
    return retainCanvas(id);
}

export function retainCanvas(id: string) {
    const entry = useLiveCanvases.getState().entries.get(id);
    if (!entry || entry.session.signal.aborted) throw new Error("画布会话已结束");
    entry.references++;
    return () => {
        if (--entry.references === 0) void entry.session.close().catch(error => console.error("画布退出保存失败", error));
    };
}

export function attachCanvas(session: CanvasSession, target: HTMLElement | null) {
    const entry = useLiveCanvases.getState().entries.get(session.projectId);
    if (!entry || entry.session !== session) return;
    entry.target = target ?? undefined;
    useLiveCanvases.setState(s => ({ entries: new Map(s.entries) }));
}
