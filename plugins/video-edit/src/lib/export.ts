import { outputSize, type Timeline, type TimelineAsset, type TextClip } from "@infinite-canvas/video-runtime/timeline";
import { textOverlay } from "./render-text.ts";

type ExportDependencies = {
    read(asset: TimelineAsset, signal: AbortSignal): Promise<Blob>;
    image(file: Blob, asset: TimelineAsset, signal: AbortSignal): Promise<Blob>;
    text(clip: TextClip, width: number, height: number): Promise<Blob>;
    encode(timeline: Timeline, media: ReadonlyMap<string, Blob>, overlays: ReadonlyMap<string, Blob>, signal: AbortSignal, onPhase: (phase: "loading" | "encoding") => void): Promise<Blob>;
    deliver(file: Blob, signal: AbortSignal): Promise<void>;
};

export async function runTimelineExport(timeline: Timeline, signal: AbortSignal, onPhase: (value: string) => void, dependencies: ExportDependencies) {
    signal.throwIfAborted();
    const used = new Set([...timeline.visual, ...timeline.audio].map(clip => clip.assetId));
    const media = new Map<string, Blob>();
    const overlays = new Map<string, Blob>();
    onPhase("读取素材");
    for (const id of used) {
        const asset = timeline.assets.find(asset => asset.id === id);
        if (!asset) throw new Error("时间线素材已丢失");
        let file = await dependencies.read(asset, signal);
        signal.throwIfAborted();
        if (asset.kind === "image") file = await dependencies.image(file, asset, signal);
        signal.throwIfAborted();
        media.set(id, file);
    }
    const { width, height } = outputSize(timeline);
    if (timeline.text.length) onPhase("绘制字幕");
    for (const clip of timeline.text) {
        const file = await dependencies.text(clip, width, height);
        signal.throwIfAborted();
        overlays.set(clip.id, file);
    }
    const file = await dependencies.encode(timeline, media, overlays, signal, phase => onPhase(phase === "loading" ? "加载编码器" : "编码视频"));
    signal.throwIfAborted();
    onPhase(timeline.destination === "canvas" ? "导入画布" : "下载视频");
    await dependencies.deliver(file, signal);
    signal.throwIfAborted();
}

export async function imageForEncoding(file: Blob, asset: TimelineAsset, signal: AbortSignal) {
    signal.throwIfAborted();
    const url = URL.createObjectURL(file);
    const image = new Image();
    try {
        await new Promise<void>((resolve, reject) => {
            const clear = () => { image.onload = null; image.onerror = null; signal.removeEventListener("abort", abort); };
            const abort = () => { clear(); image.src = ""; reject(signal.reason); };
            image.onload = () => { clear(); resolve(); };
            image.onerror = () => { clear(); reject(new Error(`无法编码图片：${asset.name}`)); };
            signal.addEventListener("abort", abort, { once: true });
            image.src = url;
        });
        signal.throwIfAborted();
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        canvas.getContext("2d")!.drawImage(image, 0, 0);
        const result = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
        signal.throwIfAborted();
        if (!result) throw new Error(`无法编码图片：${asset.name}`);
        return result;
    } finally { URL.revokeObjectURL(url); }
}

export const renderExportText = textOverlay;
export function downloadFile(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}
