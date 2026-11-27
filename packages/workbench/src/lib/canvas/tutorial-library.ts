import type { CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import type { Position } from "@infinite-canvas/shared/canvas/schema/canvas";
import { prepareTutorialWorkflow, type TutorialWorkflow, type WorkflowModelResolver } from "./tutorial-workflow";

import type { WorkflowDocument } from "@workbench/services/cloud/tutorial-workflow-types";

export type CanvasTutorialItem = { id: string; title: string; description: string; category: string } & (
    | { format: "workflow"; nodeCount: number }
    | { format: "markdown"; content: string }
    | { format: "link"; href: string }
);
/** 云 host 提供当前登录会话 signal；退出、换号或卸载时必须中断。 */
export interface CanvasTutorialLibrary {
    signal: AbortSignal;
    list(page: number, signal: AbortSignal): Promise<{ items: CanvasTutorialItem[]; total: number }>;
    load(id: string, signal: AbortSignal): Promise<WorkflowDocument | undefined>;
    readMedia(file: TutorialWorkflow["media"][number], signal: AbortSignal): Promise<Blob>;
    resolveModel: WorkflowModelResolver;
}
let library: CanvasTutorialLibrary | undefined;
let lifetime = new AbortController();
const listeners = new Set<() => void>();
export const subscribeCanvasTutorialLibrary = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const getCanvasTutorialLibrary = () => library;
export function registerCanvasTutorialLibrary(adapter: CanvasTutorialLibrary) {
    const clear = () => {
        if (library !== adapter) return;
        lifetime.abort();
        library = undefined;
        for (const listener of listeners) listener();
    };
    lifetime.abort();
    lifetime = new AbortController();
    library = adapter.signal.aborted ? undefined : adapter;
    adapter.signal.addEventListener("abort", clear, { once: true });
    for (const listener of listeners) listener();
    return () => { adapter.signal.removeEventListener("abort", clear); clear(); };
}

/** 私有化完成后仅追加图；不替换当前画布，不复用教程节点 ID。 */
export async function prepareCanvasTutorialInsert(id: string, center: Position, signal: AbortSignal) {
    const adapter = library;
    if (!adapter) throw new Error("公共教程库尚未连接");
    const active = AbortSignal.any([signal, adapter.signal, lifetime.signal]);
    active.throwIfAborted();
    const input = await adapter.load(id, active);
    active.throwIfAborted();
    const graph = await prepareTutorialWorkflow(input, adapter.readMedia, adapter.resolveModel, center, active);
    active.throwIfAborted();
    if (library !== adapter) throw new Error("公共教程会话已变更，请重试");
    const ops: CanvasDocumentOp[] = [
        ...graph.nodes.map((node) => ({ type: "add_node" as const, node })),
        ...graph.connections.map((connection) => ({ type: "connect_nodes" as const, connection })),
    ];
    return { transaction: { ops, selection: { nodeIds: graph.nodes.map((node) => node.id), connectionId: null } }, signal: active };
}
