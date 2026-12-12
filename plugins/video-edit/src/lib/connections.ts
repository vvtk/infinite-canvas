import type { CanvasSnapshot } from "@infinite-canvas/plugin-sdk";
import { canvasAssets, type CanvasAsset } from "./media.ts";
import { appendAsset } from "./timeline.ts";
import type { TimelineSession } from "./session.ts";
import type { TimelineAsset } from "@infinite-canvas/video-runtime/timeline";

type Load = (source: CanvasAsset, signal: AbortSignal) => Promise<{ asset: TimelineAsset; file: Blob }>;

// Observe once per session, even when both the node and its fullscreen view are mounted.
export function watchConnections(session: TimelineSession, target: string, load: Load) {
    let active = new Map<string, AbortController>();
    let initial = true;
    let queue = Promise.resolve();
    const idle = (signal: AbortSignal) => new Promise<void>(resolve => {
        const check = () => {
            if (!signal.aborted && session.getTransport().busy) return;
            unsubscribe();
            signal.removeEventListener("abort", check);
            resolve();
        };
        const unsubscribe = session.subscribeTransport(check);
        signal.addEventListener("abort", check);
        check();
    });
    async function insert(source: CanvasAsset, connectionId: string, first: boolean, signal: AbortSignal) {
        signal.throwIfAborted();
        const find = () => session.getSnapshot().timeline.assets.find(item => item.sourceId === source.id);
        const saved = find();
        if (saved?.connectionId === connectionId || (first && saved && !saved.connectionId)) return;
        const loaded = saved ? undefined : await load(source, signal);
        if (session.getTransport().busy) await idle(signal);
        signal.throwIfAborted();
        const existing = find();
        const asset = existing ?? loaded?.asset ?? saved!;
        if (!existing && loaded) session.files.set(asset.slot, loaded.file);
        const next = appendAsset(session.getSnapshot().timeline, asset, 0);
        next.assets.find(item => item.id === asset.id)!.connectionId = connectionId;
        session.commit(next);
        await session.flush();
    }
    return ({ nodes, connections }: Pick<CanvasSnapshot, "nodes" | "connections">) => {
        const byId = new Map(nodes.map(node => [node.id, node]));
        const current = new Map<string, AbortController>();
        const first = initial;
        initial = false;
        for (const edge of connections) {
            if (edge.toNodeId !== target) continue;
            const node = byId.get(edge.fromNodeId);
            if (!node) continue;
            for (const source of canvasAssets([node])) {
                const key = JSON.stringify([edge.id, source.id]);
                const previous = active.get(key);
                const controller = previous ?? new AbortController();
                current.set(key, controller);
                if (previous) continue;
                const signal = AbortSignal.any([session.signal, controller.signal]);
                queue = queue.then(() => insert(source, edge.id, first, signal)).catch(error => {
                    if (!signal.aborted) session.reportError(error);
                });
            }
        }
        for (const [key, controller] of active) if (!current.has(key)) controller.abort();
        active = current;
        return queue;
    };
}
