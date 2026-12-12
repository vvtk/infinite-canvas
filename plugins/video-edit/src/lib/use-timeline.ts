import { useEffect, useSyncExternalStore } from "react";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import type { TimelineAsset } from "@infinite-canvas/video-runtime/timeline";
import { TimelineSession } from "./session.ts";
import { readTimeline } from "./timeline.ts";

type Entry = {
    session: TimelineSession;
    contexts: Map<AbortSignal, CanvasNodeContext>;
    context(): CanvasNodeContext;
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
        const contexts = new Map([[ctx.scope.signal, ctx]]);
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
        entry = {
            session, contexts, context,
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
        const unsubscribe = canvas.subscribe(() => { if (!canvas.getNodes().some(node => node.id === ctx.node.id)) controller.abort(); });
        signal.addEventListener("abort", () => { unsubscribe(); sessions.delete(key); }, { once: true });
        sessions.set(key, entry);
    }
    entry.contexts.set(ctx.scope.signal, ctx);
    const current = entry;
    useEffect(() => () => { current.contexts.delete(ctx.scope.signal); }, [current, ctx.scope.signal]);
    const snapshot = useSyncExternalStore(current.session.subscribe, current.session.getSnapshot);
    return { ...current, ...snapshot };
}
