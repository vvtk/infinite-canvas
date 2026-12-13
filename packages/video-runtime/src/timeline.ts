export type TimelineAsset = {
    id: string;
    slot: string;
    name: string;
    kind: "image" | "video" | "audio";
    duration: number;
    width: number;
    height: number;
    mimeType: string;
    sourceId?: string;
    connectionId?: string;
};

export type MediaClip = { id: string; assetId: string; in: number; out: number; volume: number; muted: boolean };
export type AudioClip = MediaClip & { start: number };
export const fontFamilies = [
    "默认字体", "思源黑体", "思源宋体", "HarmonyOS Sans", "MiSans", "宋体", "黑体", "微软雅黑", "苹方",
    "Noto Sans SC", "Noto Serif SC", "Arial", "Helvetica", "Times New Roman", "Courier New",
] as const;
export type TextStyle = {
    fontFamily: typeof fontFamilies[number]; bold: boolean; italic: boolean; underline: boolean;
    x: number; y: number; fontSize: number; color: string; stroke: string; strokeWidth: number; align: "left" | "center" | "right";
};
export type TextClip = { id: string; start: number; duration: number; text: string; subtitle: boolean; style: TextStyle };
export type Timeline = {
    assets: TimelineAsset[];
    visual: MediaClip[];
    audio: AudioClip[];
    text: TextClip[];
    aspectRatio: string;
    resolution: "source" | "720" | "1080";
    destination: "canvas" | "download";
    filename: string;
};

export const textFontSizes = [5, 6, 7, 8, 9, 10, 11, 12, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 96, 120];
export function fontSizeOptions(value: number, custom: number[] = []) {
    return [...new Set([...textFontSizes, ...custom, value].filter(size => Number.isFinite(size) && size > 0))].sort((a, b) => a - b);
}

export const aspectRatios = ["auto", "2.35:1", "21:9", "1.85:1", "16:9", "3:2", "4:3", "1:1", "3:4", "2:3", "9:16"];
export const defaultTextStyle: TextStyle = { fontFamily: "默认字体", bold: false, italic: false, underline: false, x: 0.5, y: 0.85, fontSize: 48, color: "#ffffff", stroke: "#000000", strokeWidth: 3, align: "center" };
export const clipDuration = (clip: MediaClip) => clip.out - clip.in;

export function visualSegments(timeline: Timeline) {
    let start = 0;
    return timeline.visual.map(clip => {
        const segment = { clip, start, end: start + clipDuration(clip) };
        start = segment.end;
        return segment;
    });
}

export function timelineDuration(timeline: Timeline) {
    return Math.max(0, ...visualSegments(timeline).map(item => item.end), ...timeline.audio.map(clip => clip.start + clipDuration(clip)), ...timeline.text.map(clip => clip.start + clip.duration));
}

export function outputSize(timeline: Timeline) {
    const first = timeline.assets.find(asset => asset.id === timeline.visual[0]?.assetId);
    const sourceWidth = first?.width || 1920;
    const sourceHeight = first?.height || 1080;
    const [a, b] = timeline.aspectRatio === "auto" ? [sourceWidth, sourceHeight] : timeline.aspectRatio.split(":").map(Number);
    const ratio = a / b;
    const height = timeline.resolution === "source" ? sourceHeight : Number(timeline.resolution);
    // Portrait presets use the same short-edge resolution as landscape presets.
    const width = timeline.resolution !== "source" && ratio < 1 ? height : height * ratio;
    return { width: Math.max(2, Math.round(width / 2) * 2), height: Math.max(2, Math.round((width / ratio) / 2) * 2) };
}

export function formatTime(seconds: number, frames = false) {
    const value = Math.max(0, seconds);
    const minutes = Math.floor(value / 60).toString().padStart(2, "0");
    const whole = Math.floor(value % 60).toString().padStart(2, "0");
    return `${minutes}:${whole}${frames ? `:${Math.floor((value % 1) * 30).toString().padStart(2, "0")}` : ""}`;
}
