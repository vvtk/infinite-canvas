import { create } from "zustand";
import type { ArtifactScope } from "@infinite-canvas/shared/agent-artifact";
import type { CanvasNodeData, Position } from "@infinite-canvas/shared/canvas/schema/canvas";
import { sketchupImageSource } from "@workbench/lib/agent/sketchup-source";

type PendingImport = { canvasId: string; file: File; id: string; sourceScope?: ArtifactScope };

// 只在当前窗口传递用户明确选择的文件，路由和持久化历史不携带文件正文。
export const useArtifactImport = create<{ pending?: PendingImport }>(() => ({}));
export function requestArtifactImport(canvasId: string, file: File, sourceScope?: ArtifactScope) {
    const id = crypto.randomUUID();
    useArtifactImport.setState({ pending: { canvasId, file, id, sourceScope } });
    return id;
}

export function artifactMediaInput({ canvasId, file, sourceScope }: PendingImport, nodes: readonly CanvasNodeData[], position: Position) {
    const sourceNodeId = file.type.startsWith("image/") && sketchupImageSource(sourceScope, canvasId, nodes);
    return sourceNodeId ? { sourceNodeId, files: [file] } : { position, files: [file] };
}
