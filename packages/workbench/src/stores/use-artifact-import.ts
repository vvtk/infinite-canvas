import { create } from "zustand";

// 只在当前窗口传递用户明确选择的文件，路由和持久化历史不携带文件正文。
export const useArtifactImport = create<{ pending?: { canvasId: string; file: File; id: string } }>(() => ({}));
export function requestArtifactImport(canvasId: string, file: File) {
    const id = crypto.randomUUID();
    useArtifactImport.setState({ pending: { canvasId, file, id } });
    return id;
}
