import type { CanvasNodeContext, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import type { TimelineAsset } from "@infinite-canvas/video-runtime/timeline";
import { newId } from "./timeline.ts";

export type CanvasAsset = { id: string; name: string; kind: TimelineAsset["kind"]; storageKey?: string; url?: string; duration?: number };

export function canvasAssets(nodes: readonly ReadonlyCanvasNode[]): CanvasAsset[] {
    const sources = nodes.flatMap<CanvasAsset>(node => {
        if (node.type !== "image" && node.type !== "video" && node.type !== "audio") return [];
        const metadata = node.metadata;
        const kind = node.type;
        const results = kind === "image" ? metadata?.images : metadata?.mediaResults;
        if (results?.length) return results.filter(item => item.storageKey || item.content).map((item, index) => ({ id: `${node.id}:${item.id}`, name: `${node.title || "素材"}${results.length > 1 ? ` ${index + 1}` : ""}`, kind, storageKey: item.storageKey, url: item.content, duration: "durationMs" in item && typeof item.durationMs === "number" ? item.durationMs / 1000 : undefined }));
        return metadata?.storageKey || metadata?.content ? [{ id: node.id, name: node.title || "素材", kind, storageKey: metadata.storageKey, url: metadata.content, duration: metadata.durationMs === undefined ? undefined : metadata.durationMs / 1000 }] : [];
    });
    return [...new Map(sources.map(source => [source.id, source])).values()];
}

export async function inspectMedia(file: Blob, name: string, signal: AbortSignal): Promise<TimelineAsset> {
    signal.throwIfAborted();
    const kind = file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video" : file.type.startsWith("audio/") ? "audio" : undefined;
    if (!kind) throw new Error(`不支持的素材类型：${name}`);
    const url = URL.createObjectURL(file);
    try {
        const info = await new Promise<{ width: number; height: number; duration: number }>((resolve, reject) => {
            const element = kind === "image" ? new Image() : document.createElement(kind);
            const clear = () => { signal.removeEventListener("abort", abort); element.onload = null; element.onerror = null; if (element instanceof HTMLMediaElement) { element.onloadedmetadata = null; element.removeAttribute("src"); element.load(); } };
            const finish = (value?: { width: number; height: number; duration: number }, error?: unknown) => { clear(); if (value) resolve(value); else reject(error); };
            const abort = () => finish(undefined, signal.reason);
            signal.addEventListener("abort", abort, { once: true });
            element.onerror = () => finish(undefined, new Error(`浏览器无法读取素材：${name}`));
            if (element instanceof HTMLImageElement) element.onload = () => finish({ width: element.naturalWidth, height: element.naturalHeight, duration: 3 });
            else {
                element.preload = "metadata";
                element.onloadedmetadata = () => {
                    if (!Number.isFinite(element.duration) || element.duration <= 0) return finish(undefined, new Error(`无法读取素材时长：${name}`));
                    finish({ width: element instanceof HTMLVideoElement ? element.videoWidth : 0, height: element instanceof HTMLVideoElement ? element.videoHeight : 0, duration: element.duration });
                };
            }
            element.src = url;
        });
        signal.throwIfAborted();
        const id = newId();
        return { id, slot: `timeline-${id}`, name, kind, ...info, mimeType: file.type };
    } finally {
        URL.revokeObjectURL(url);
    }
}

export async function readCanvasAsset(ctx: CanvasNodeContext, source: CanvasAsset, signal: AbortSignal) {
    const file = source.kind === "image" ? await ctx.images.read(source.storageKey, source.url, signal) : await ctx.media.read(source.storageKey, source.url, signal);
    // Some remote responses omit Content-Type; the canvas already knows the media kind.
    const blob = file.type.startsWith(`${source.kind}/`) ? file : file.slice(0, file.size, `${source.kind}/${source.kind === "image" ? "png" : source.kind === "video" ? "mp4" : "mpeg"}`);
    const asset = await inspectMedia(blob, source.name, signal);
    return { asset: { ...asset, sourceId: source.id }, file: blob };
}
