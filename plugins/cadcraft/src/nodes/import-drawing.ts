import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";

export const drawingFileAccept = ".dxf,application/dxf";
const pendingImports = new Map<string, () => File | undefined>();
const importKey = (ctx: CanvasNodeContext) => JSON.stringify([ctx.scope.projectId, ctx.node.id]);

export function stageImport(canvasId: string, nodeId: string, file: File, signal: AbortSignal) {
    signal.throwIfAborted();
    const key = JSON.stringify([canvasId, nodeId]);
    pendingImports.get(key)?.();
    const clear = () => {
        pendingImports.delete(key);
        signal.removeEventListener("abort", clear);
    };
    pendingImports.set(key, () => {
        clear();
        return signal.aborted ? undefined : file;
    });
    signal.addEventListener("abort", clear, { once: true });
    return clear;
}

export function chooseDrawingImport(ctx: CanvasNodeContext) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = drawingFileAccept;
    input.onchange = () => {
        const file = input.files?.[0];
        const signal = ctx.scope.signal;
        if (!file || signal.aborted || !ctx.getNode(ctx.node.id)) return;
        const clear = stageImport(ctx.scope.projectId!, ctx.node.id, file, signal);
        try {
            ctx.openPanel();
        } catch (error) {
            clear();
            throw error;
        }
    };
    input.click();
}

export function takeDrawingImport(ctx: CanvasNodeContext) {
    return pendingImports.get(importKey(ctx))?.();
}
