import { captureDecodedVideoFrame, seekVideoFrame, waitForVideo } from "@workbench/lib/canvas/canvas-video-frame";

export function formatVideoTime(seconds: number) {
    const value = Math.max(0, Math.floor(seconds || 0));
    return `${Math.floor(value / 60).toString().padStart(2, "0")}:${(value % 60).toString().padStart(2, "0")}`;
}

export async function videoTimelineFrames(url: string, count: number, signal: AbortSignal, append: (blob: Blob) => void) {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    try {
        await waitForVideo(video, "loadedmetadata", signal, () => { video.src = url; video.load(); });
        for (let index = 0; index < count; index++) {
            await seekVideoFrame(video, video.duration * index / Math.max(1, count - 1), signal);
            const height = 64;
            const width = Math.max(1, Math.round(height * video.videoWidth / video.videoHeight));
            const blob = await captureDecodedVideoFrame(video, signal, width, height);
            signal.throwIfAborted();
            append(blob);
        }
    } finally {
        video.removeAttribute("src");
        video.load();
    }
}
