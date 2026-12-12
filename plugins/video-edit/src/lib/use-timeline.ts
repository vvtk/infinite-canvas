import { useLayoutEffect, useSyncExternalStore } from "react";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import type { TimelineAsset } from "@infinite-canvas/video-runtime/timeline";
import { TimelineSession } from "./session.ts";
import { watchConnections } from "./connections.ts";
import { readCanvasAsset } from "./media.ts";
import { readTimeline } from "./timeline.ts";

type Entry = {
    session: TimelineSession;
    contexts: Map<AbortSignal, CanvasNodeContext>;
    sync(): void;
    read(asset: TimelineAsset, signal: AbortSignal): Promise<Blob>;
};
const sessions = new Map<string, Entry>();

export function useTimeline(ctx: CanvasNodeContext) {
    const key = `${ctx.plugin.id}:${ctx.scope.projectId}:${ctx.node.id}`;
    let entry = sessions.get(key);
    if (!entry) {
        const canvas = ctx.plugin.canvas();
        const controller = new AbortController();
        const signal = AbortSignal.any([canvas.signal, controller.signal]);
        const contexts = new Map<AbortSignal, CanvasNodeContext>();
        const context = () => {
            const current = [...contexts.values()].find(value => !value.scope.signal.aborted);
            if (!current) throw new Error("时间线视图已关闭");
            return current;
        };
        let timeline;
        let error = "";
        try { timeline = readTimeline(ctx.node.metadata?.videoEditTimeline); }
        catch (reason) { timeline = readTimeline(undefined); error = reason instanceof Error ? reason.message : "无法读取时间线"; }
        const session = new TimelineSession(timeline, async (value, files) => {
            if (error) throw new Error(error);
            await context().updateMetadata({ videoEditTimeline: value }, { signal, keys: value.assets.map(asset => asset.slot), files: [...files].map(([key, file]) => ({ key, file })) });
        }, signal, error);
        const observe = watchConnections(session, ctx.node.id, (source, signal) => readCanvasAsset(context(), source, signal));
        const sync = () => {
            if (!signal.aborted && !error && contexts.size) void observe(canvas.getSnapshot());
        };
        entry = {
            session, contexts, sync,
            async read(asset, readSignal) {
                readSignal.throwIfAborted();
                const file = session.files.get(asset.slot);
                if (file) return file;
                const current = context();
                const attachment = current.getNode(current.node.id)?.metadata?.attachments?.find(item => item.slot === asset.slot);
                if (!attachment) throw new Error(`素材已丢失：${asset.name}`);
                return current.media.read(attachment.storageKey, undefined, readSignal);
            },
        };
        const unsubscribe = canvas.subscribe(() => {
            const node = canvas.getNodes().find(node => node.id === ctx.node.id);
            if (!node) { controller.abort(); return; }
            sync();
            if (!session.getSnapshot().dirty) {
                try { session.restore(readTimeline(node.metadata?.videoEditTimeline)); } catch { /* Keep the last readable draft. */ }
            }
        });
        signal.addEventListener("abort", () => { unsubscribe(); sessions.delete(key); }, { once: true });
        sessions.set(key, entry);
    }
    const current = entry;
    // Register before child preview effects read saved attachments, including StrictMode remounts.
    useLayoutEffect(() => {
        current.contexts.set(ctx.scope.signal, ctx);
        current.sync();
        return () => { if (current.contexts.get(ctx.scope.signal) === ctx) current.contexts.delete(ctx.scope.signal); };
    }, [current, ctx]);
    const snapshot = useSyncExternalStore(current.session.subscribe, current.session.getSnapshot);
    return { ...current, ...snapshot };
}
