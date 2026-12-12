import { z } from "zod";
import SrtParser from "srt-parser-2";
import { aspectRatios, clipDuration, defaultTextStyle, fontFamilies, visualSegments, type Timeline, type TimelineAsset, type TextClip } from "@infinite-canvas/video-runtime/timeline";

const nonnegative = z.number().finite().nonnegative();
const mediaClip = z.object({ id: z.string().min(1), assetId: z.string().min(1), in: nonnegative, out: z.number().finite().positive(), volume: nonnegative.max(1), muted: z.boolean() });
const textStyle = z.object({
    fontFamily: z.enum(fontFamilies).default(defaultTextStyle.fontFamily),
    bold: z.boolean().default(false), italic: z.boolean().default(false), underline: z.boolean().default(false),
    x: z.number().min(0).max(1), y: z.number().min(0).max(1), fontSize: z.number().finite().positive(), color: z.string().regex(/^#[a-f\d]{6}$/i), stroke: z.string().regex(/^#[a-f\d]{6}$/i), strokeWidth: nonnegative, align: z.enum(["left", "center", "right"]) });
const schema = z.object({
    assets: z.array(z.object({ id: z.string().min(1), slot: z.string().min(1), name: z.string(), kind: z.enum(["image", "video", "audio"]), duration: z.number().finite().positive(), width: nonnegative, height: nonnegative, mimeType: z.string(), sourceId: z.string().optional(), connectionId: z.string().optional() })),
    visual: z.array(mediaClip),
    audio: z.array(mediaClip.extend({ start: nonnegative })),
    text: z.array(z.object({ id: z.string().min(1), start: nonnegative, duration: z.number().finite().positive(), text: z.string(), subtitle: z.boolean(), style: textStyle })),
    aspectRatio: z.string().refine(value => aspectRatios.includes(value)),
    resolution: z.enum(["source", "720", "1080"]), destination: z.enum(["canvas", "download"]), filename: z.string(),
});

export function ignoreEditShortcut(target: Pick<Element, "closest">, composing: boolean) {
    return composing || !!target.closest("input,select,textarea,button,[contenteditable=true],[role=slider],[role=separator],[role=menuitem]");
}

export const newId = () => crypto.randomUUID();
export function emptyTimeline(): Timeline {
    return { assets: [], visual: [], audio: [], text: [], aspectRatio: "auto", resolution: "source", destination: "canvas", filename: "时间线" };
}

export function readTimeline(value: unknown): Timeline {
    if (value === undefined) return emptyTimeline();
    const result = schema.parse(value);
    const ids = [...result.visual, ...result.audio, ...result.text].map(clip => clip.id);
    if (new Set(ids).size !== ids.length || new Set(result.assets.map(asset => asset.id)).size !== result.assets.length || new Set(result.assets.map(asset => asset.slot)).size !== result.assets.length) throw new Error("时间线包含重复标识");
    for (const [clips, audio] of [[result.visual, false], [result.audio, true]] as const) {
        for (const clip of clips) {
            const asset = result.assets.find(item => item.id === clip.assetId);
            if (!asset || (asset.kind === "audio") !== audio || clip.out <= clip.in || (asset.kind !== "image" && clip.out > asset.duration)) throw new Error("时间线素材或片段区间无效");
        }
    }
    return result;
}

export function appendAsset(timeline: Timeline, asset: TimelineAsset, start: number): Timeline {
    const next = structuredClone(timeline);
    if (!next.assets.some(item => item.id === asset.id)) next.assets.push(asset);
    const clip = { id: newId(), assetId: asset.id, in: 0, out: asset.kind === "image" ? 3 : asset.duration, volume: 1, muted: false };
    if (asset.kind === "audio") next.audio.push({ ...clip, start });
    else next.visual.push(clip);
    return next;
}

export function addText(timeline: Timeline, start: number): Timeline {
    return { ...timeline, text: [...timeline.text, { id: newId(), start, duration: 3, text: "默认文本", subtitle: false, style: { ...defaultTextStyle } }] };
}

export function textRows(clips: TextClip[]) {
    const rows: TextClip[][] = [];
    for (const clip of [...clips].sort((a, b) => a.start - b.start)) {
        const row = rows.find(items => {
            const last = items.at(-1)!;
            return last.start + last.duration <= clip.start;
        });
        if (row) row.push(clip);
        else rows.push([clip]);
    }
    return rows;
}

export function editText(timeline: Timeline, id: string, patch: Partial<Pick<TextClip, "text" | "subtitle">> & { style?: Partial<TextClip["style"]> }): Timeline {
    const text = timeline.text.map(clip => clip.id === id ? { ...clip, ...patch, style: { ...clip.style, ...patch.style } } : clip);
    return { ...timeline, text };
}

export function applyTextStyle(timeline: Timeline, id: string): Timeline {
    const source = timeline.text.find(clip => clip.id === id);
    if (!source) return timeline;
    return { ...timeline, text: timeline.text.map(clip => ({ ...clip, style: { ...source.style, x: clip.style.x, y: clip.style.y } })) };
}

export function removeClip(timeline: Timeline, id: string): Timeline {
    if (![...timeline.visual, ...timeline.audio, ...timeline.text].some(clip => clip.id === id)) return timeline;
    return { ...timeline, visual: timeline.visual.filter(clip => clip.id !== id), audio: timeline.audio.filter(clip => clip.id !== id), text: timeline.text.filter(clip => clip.id !== id) };
}

export function splitClip(timeline: Timeline, id: string, time: number): Timeline {
    const next = structuredClone(timeline);
    const visual = visualSegments(next).find(item => item.clip.id === id);
    const audio = next.audio.find(item => item.id === id);
    const text = next.text.find(item => item.id === id);
    const clip = visual?.clip ?? audio ?? text;
    if (!clip) return timeline;
    const start = visual?.start ?? (audio ?? text)!.start;
    const duration = text ? text.duration : clipDuration(visual?.clip ?? audio!);
    const offset = time - start;
    if (offset <= 0 || offset >= duration) return timeline;
    if (text) {
        next.text.splice(next.text.indexOf(text) + 1, 0, { ...structuredClone(text), id: newId(), start: time, duration: duration - offset });
        text.duration = offset;
    } else {
        const media = visual?.clip ?? audio!;
        const tail = { ...media, id: newId(), in: media.in + offset };
        media.out = tail.in;
        if (audio) next.audio.splice(next.audio.indexOf(audio) + 1, 0, { ...tail, start: time });
        else next.visual.splice(next.visual.indexOf(media) + 1, 0, tail);
    }
    return next;
}

export function trimAtPlayhead(timeline: Timeline, id: string, time: number, side: "left" | "right") {
    const next = splitClip(timeline, id, time);
    if (next === timeline) return timeline;
    const before = [...timeline.visual, ...timeline.audio, ...timeline.text];
    const tail = [...next.visual, ...next.audio, ...next.text].find(clip => !before.some(item => item.id === clip.id))!;
    return removeClip(next, side === "left" ? id : tail.id);
}

export function moveClip(timeline: Timeline, id: string, time: number): Timeline {
    const visual = timeline.visual.find(clip => clip.id === id);
    if (visual) {
        const next = timeline.visual.filter(clip => clip.id !== id);
        let start = 0;
        let index = 0;
        for (const clip of next) {
            if (time < start + clipDuration(clip) / 2) break;
            start += clipDuration(clip);
            index++;
        }
        next.splice(index, 0, visual);
        return next.every((clip, i) => clip === timeline.visual[i]) ? timeline : { ...timeline, visual: next };
    }
    const start = Math.max(0, time);
    return { ...timeline, audio: timeline.audio.map(clip => clip.id === id ? { ...clip, start } : clip), text: timeline.text.map(clip => clip.id === id ? { ...clip, start } : clip) };
}

export function resizeClip(timeline: Timeline, id: string, edge: "left" | "right", delta: number): Timeline {
    const next = structuredClone(timeline);
    const text = next.text.find(clip => clip.id === id);
    if (text) {
        const offset = edge === "left" ? Math.max(-text.start, Math.min(text.duration - 1 / 30, delta)) : Math.max(1 / 30 - text.duration, delta);
        if (edge === "left") { text.start += offset; text.duration -= offset; }
        else text.duration += offset;
        return next;
    }
    const clip = next.visual.find(clip => clip.id === id) ?? next.audio.find(clip => clip.id === id);
    if (!clip) return timeline;
    const audio = next.audio.find(item => item.id === id);
    const asset = next.assets.find(item => item.id === clip.assetId)!;
    if (edge === "left") {
        const offset = Math.max(-clip.in, audio ? -audio.start : -clip.in, Math.min(clipDuration(clip) - 1 / 30, delta));
        clip.in += offset;
        if (audio) audio.start += offset;
    } else clip.out = Math.max(clip.in + 1 / 30, Math.min(asset.kind === "image" ? Infinity : asset.duration, clip.out + delta));
    return next;
}

export function zoomTimeline(zoom: number, scrollLeft: number, pointerOffset: number, deltaY: number) {
    const nextZoom = Math.max(1, Math.min(2160, zoom * (deltaY > 0 ? 0.85 : 1.15)));
    const time = Math.max(0, (scrollLeft + pointerOffset - 52) / zoom);
    return { zoom: nextZoom, scrollLeft: Math.max(0, 52 + time * nextZoom - pointerOffset) };
}

export function snapTime(timeline: Timeline, value: number, zoom: number, excluded: string | null, playhead: number) {
    const points = [0, playhead];
    for (const item of visualSegments(timeline)) if (item.clip.id !== excluded) points.push(item.start, item.end);
    for (const clip of timeline.audio) if (clip.id !== excluded) points.push(clip.start, clip.start + clipDuration(clip));
    for (const clip of timeline.text) if (clip.id !== excluded) points.push(clip.start, clip.start + clip.duration);
    const closest = points.reduce((best, point) => Math.abs(point - value) < Math.abs(best - value) ? point : best, points[0]);
    return Math.max(0, Math.abs(closest - value) * zoom <= 8 ? closest : Math.round(value * 30) / 30);
}

export function importSrt(source: string, start = 0): TextClip[] {
    const parser = new SrtParser();
    const entries = parser.fromSrt(source);
    if (!entries.length) throw new Error("SRT 文件没有有效字幕");
    return entries.map(entry => {
        if (!Number.isFinite(entry.startSeconds) || !Number.isFinite(entry.endSeconds) || entry.startSeconds < 0 || entry.endSeconds <= entry.startSeconds) throw new Error("SRT 字幕时间无效");
        return { id: newId(), start: entry.startSeconds + start, duration: entry.endSeconds - entry.startSeconds, text: entry.text, subtitle: true, style: { ...defaultTextStyle } };
    });
}

export function exportSrt(timeline: Timeline) {
    const parser = new SrtParser();
    const timestamp = (seconds: number) => `${Math.floor(seconds / 3600).toString().padStart(2, "0")}${new Date(Math.round(seconds * 1000)).toISOString().slice(13, 23).replace(".", ",")}`;
    return parser.toSrt(timeline.text.filter(clip => clip.subtitle).sort((a, b) => a.start - b.start).map((clip, index) => ({
        id: String(index + 1), startTime: timestamp(clip.start), endTime: timestamp(clip.start + clip.duration), startSeconds: clip.start, endSeconds: clip.start + clip.duration, text: clip.text,
    })));
}
