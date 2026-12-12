import { clipDuration, outputSize, timelineDuration, visualSegments, type Timeline } from "./timeline.ts";

export type TimelineInput = { path: string; video?: number; audio?: number };
const seconds = (value: number) => value.toFixed(6);

export function timelineArgs(timeline: Timeline, media: ReadonlyMap<string, TimelineInput>, overlays: ReadonlyMap<string, string>): string[] {
    const duration = timelineDuration(timeline);
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("时间线没有可导出的片段");
    const { width, height } = outputSize(timeline);
    const args: string[] = [];
    const filters: string[] = [];
    const sounds: string[] = [];
    const visuals = visualSegments(timeline);
    let input = 0;
    const inputByAsset = new Map<string, { index: number; info: TimelineInput }>();
    const source = (assetId: string) => {
        const info = media.get(assetId);
        if (!info) throw new Error("时间线素材已丢失");
        return info;
    };
    const ensureInput = (assetId: string, image = false) => {
        const existing = inputByAsset.get(assetId);
        if (existing) return existing;
        const info = source(assetId);
        const index = input++;
        if (image) args.push("-loop", "1", "-framerate", "30");
        args.push("-i", info.path);
        const result = { index, info };
        inputByAsset.set(assetId, result);
        return result;
    };
    const sound = (index: number, stream: number, clip: { in: number; out: number; volume: number; muted: boolean }, start: number) => {
        if (clip.muted || !clip.volume) return;
        const label = `sound${sounds.length}`;
        filters.push(`[${index}:${stream}]atrim=start=${seconds(clip.in)}:end=${seconds(clip.out)},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${seconds(clip.volume)},adelay=${Math.round(start * 1000)}:all=1[${label}]`);
        sounds.push(`[${label}]`);
    };
    for (const [{ clip, start }, visualIndex] of visuals.map((item, index) => [item, index] as const)) {
        const asset = timeline.assets.find(asset => asset.id === clip.assetId)!;
        const info = source(clip.assetId);
        if (info.video === undefined) throw new Error(`素材没有画面：${asset.name}`);
        const { index } = ensureInput(clip.assetId, asset.kind === "image");
        const range = asset.kind === "image" ? `trim=duration=${seconds(clipDuration(clip))}` : `trim=start=${seconds(clip.in)}:end=${seconds(clip.out + 1 / 30)}`;
        const scale = `scale='max(2,trunc(min(${width},${height}*dar)/2)*2)':'max(2,trunc(min(${height},${width}/dar)/2)*2)'`;
        filters.push(`[${index}:${info.video}]${range},setpts=PTS-STARTPTS,fps=30,${scale},setsar=1,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,format=yuv420p,settb=AVTB[v${visualIndex}]`);
        if (info.audio !== undefined && asset.kind === "video") sound(index, info.audio, clip, start);
    }
    if (visuals.length) {
        const labels = visuals.map((_, index) => `[v${index}]`).join("");
        const extra = duration - visuals.at(-1)!.end;
        filters.push(`${labels}concat=n=${visuals.length}:v=1:a=0${extra > 0 ? `,tpad=stop_mode=add:color=black:stop_duration=${seconds(extra)}` : ""}[base]`);
    } else filters.push(`color=c=black:s=${width}x${height}:r=30:d=${seconds(duration)}[base]`);
    for (const clip of timeline.audio) {
        const info = source(clip.assetId);
        if (info.audio === undefined) throw new Error("音频素材没有音轨");
        const { index } = ensureInput(clip.assetId);
        sound(index, info.audio, clip, clip.start);
    }
    let video = "base";
    for (const [index, clip] of timeline.text.entries()) {
        const path = overlays.get(clip.id);
        if (!path) throw new Error("字幕画面未准备完成");
        const sourceIndex = input++;
        args.push("-loop", "1", "-framerate", "30", "-t", seconds(duration), "-i", path);
        filters.push(`[${sourceIndex}:v:0]format=rgba,setpts=PTS-STARTPTS[text${index}]`);
        const next = `overlay${index}`;
        filters.push(`[${video}][text${index}]overlay=0:0:enable='gte(t,${seconds(clip.start)})*lt(t,${seconds(clip.start + clip.duration)})':eof_action=pass[${next}]`);
        video = next;
    }
    const padded = "timeline-output";
    filters.push(`[${video}]tpad=stop_mode=clone:stop_duration=${seconds(duration)}[${padded}]`);
    filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${seconds(duration)}[silence]`);
    if (sounds.length) filters.push(`[silence]${sounds.join("")}amix=inputs=${sounds.length + 1}:duration=first:normalize=0[audio]`);
    args.push("-filter_complex", filters.join(";"), "-map", `[${padded}]`, "-map", sounds.length ? "[audio]" : "[silence]", "-t", seconds(duration), "-r", "30");
    return args;
}
