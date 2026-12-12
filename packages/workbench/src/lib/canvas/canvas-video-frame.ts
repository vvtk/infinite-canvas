import type { CanvasNodeResource, VideoFramePosition } from "@infinite-canvas/plugin-sdk";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { readMediaBlob } from "@workbench/services/file-storage";
import { network } from "@workbench/services/network/runtime";


export function requireVideoFrameSource(resource: CanvasNodeResource | null, expected?: CanvasNodeResource) {
    if (expected?.signal.aborted || resource?.signal.aborted) throw new PluginError("PLUGIN_INACTIVE");
    if (expected && (resource?.kind !== expected.kind || resource.contributionId !== expected.contributionId || resource.storageKey !== expected.storageKey || resource.url !== expected.url)) throw new PluginError("PLUGIN_INACTIVE");
    if (resource?.kind !== "video" || !(resource.storageKey || resource.url)) throw new PluginError("PLUGIN_NOT_FOUND");
    return resource;
}

export async function seekVideoFrame(video: HTMLVideoElement, time: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const target = Math.max(0, Math.min(time, Math.max(0, video.duration - 0.001)));
    if (video.seeking || Math.abs(video.currentTime - target) > 0.000001) {
        await waitForVideo(video, "seeked", signal, () => { video.currentTime = target; });
    } else if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        await waitForVideo(video, "loadeddata", signal);
    }
    signal.throwIfAborted();
}

export async function captureDecodedVideoFrame(video: HTMLVideoElement, signal: AbortSignal, width = video.videoWidth, height = video.videoHeight): Promise<Blob> {
    signal.throwIfAborted();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context || !video.videoWidth) throw new PluginError("PLUGIN_OPERATION_FAILED");
    context.drawImage(video, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        try {
            canvas.toBlob(result => {
                signal.removeEventListener("abort", abort);
                if (signal.aborted) reject(signal.reason);
                else if (result) resolve(result);
                else reject(new PluginError("PLUGIN_OPERATION_FAILED"));
            }, "image/png");
        } catch (error) {
            signal.removeEventListener("abort", abort);
            reject(error);
        }
    });
    return blob;
}

export async function captureVideoFrame(source: Pick<CanvasNodeResource, "url" | "storageKey">, position: VideoFramePosition, currentTime: number, signal: AbortSignal): Promise<Blob> {
    signal.throwIfAborted();
    const blob = source.storageKey ? await readMediaBlob(source.storageKey, source.url, { signal }) : undefined;
    signal.throwIfAborted();
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    const localUrl = blob && URL.createObjectURL(blob);
    try {
        const url = localUrl || (source.url && network.url(source.url));
        if (!url) throw new PluginError("PLUGIN_NOT_FOUND");
        await waitForVideo(video, "loadedmetadata", signal, () => {
            video.src = url;
            video.load();
        });
        signal.throwIfAborted();
        const endTime = Math.max(0, video.duration - 0.001);
        const time = position === "first" ? 0 : position === "last" ? endTime : Math.min(currentTime, endTime);
        await seekVideoFrame(video, time, signal);
        return await captureDecodedVideoFrame(video, signal);
    } finally {
        try {
            video.removeAttribute("src");
            video.load();
        } finally {
            if (localUrl) URL.revokeObjectURL(localUrl);
        }
    }
}

export function waitForVideo(video: HTMLVideoElement, eventName: "loadedmetadata" | "loadeddata" | "seeked", signal: AbortSignal, start?: () => void) {
    return new Promise<void>((resolve, reject) => {
        signal.throwIfAborted();
        const cleanup = () => {
            video.removeEventListener(eventName, finish);
            video.removeEventListener("error", fail);
            signal.removeEventListener("abort", abort);
        };
        const finish = () => {
            cleanup();
            resolve();
        };
        const fail = () => {
            cleanup();
            reject(new PluginError("PLUGIN_OPERATION_FAILED", { cause: video.error }));
        };
        const abort = () => {
            cleanup();
            reject(signal.reason);
        };
        video.addEventListener(eventName, finish);
        video.addEventListener("error", fail);
        signal.addEventListener("abort", abort, { once: true });
        try { start?.(); }
        catch (error) { cleanup(); reject(error); }
    });
}
