import type { FFmpeg } from "@ffmpeg/ffmpeg";

type Stream = {
    index: number;
    codec_type: string;
    codec_name?: string;
    disposition?: { attached_pic?: number };
    width?: number;
    height?: number;
    sample_aspect_ratio?: string;
    duration?: string;
    side_data_list?: { rotation?: number }[];
};

type Clip = {
    path: string;
    width: number;
    height: number;
    duration: number;
    video: number;
    videoCodec?: string;
    audio?: number;
    audioCodec?: string;
    requiresTransform?: boolean;
};

export type VideoEdit = { kind: "trim"; source: Blob; start: number; end: number } | { kind: "merge"; sources: Blob[] };

const seconds = (value: number) => value.toFixed(6);
export const encoder = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"];
export const copyEncoder = ["-c", "copy", "-avoid_negative_ts", "make_zero", "-movflags", "+faststart"];

export async function probe(ffmpeg: FFmpeg, path: string): Promise<Clip> {
    // This WASM build may leave ret unset on success. Read and validate the probe output instead.
    await ffmpeg.ffprobe(["-v", "error", "-show_streams", "-show_format", "-of", "json", path, "-o", "probe.json"]);
    const { streams, format } = JSON.parse(await ffmpeg.readFile("probe.json", "utf8") as string) as { streams: Stream[]; format?: { duration?: string } };
    await ffmpeg.deleteFile("probe.json");
    const video = streams.find((stream) => stream.codec_type === "video" && !stream.disposition?.attached_pic);
    const audio = streams.find((stream) => stream.codec_type === "audio");
    const duration = Number(video?.duration) || Number(format?.duration);
    if (!video?.width || !video.height || !Number.isFinite(duration) || duration <= 0) throw new Error("Video metadata is missing");

    const [sarWidth, sarHeight] = (video.sample_aspect_ratio || "1:1").split(":").map(Number);
    const displayWidth = sarWidth > 0 && sarHeight > 0 ? video.width * sarWidth / sarHeight : video.width;
    const rotation = video.side_data_list?.find((item) => item.rotation !== undefined)?.rotation ?? 0;
    const swapped = Math.abs(rotation % 180) === 90;
    const requiresTransform = rotation % 360 !== 0 || sarWidth !== sarHeight || video.width % 2 !== 0 || video.height % 2 !== 0;
    return { path, width: swapped ? video.height : displayWidth, height: swapped ? displayWidth : video.height, duration, video: video.index, videoCodec: video.codec_name, audio: audio?.index, audioCodec: audio?.codec_name, requiresTransform };
}

export function canCopyTrim(clip: Clip, start: number) {
    // shortcut: only zero-based compatible clips, extend after keyframe-accurate seeking is validated.
    return start === 0 && clip.videoCodec === "h264" && (clip.audio === undefined || clip.audioCodec === "aac") && !clip.requiresTransform;
}

export function trimCopyArgs(clip: Clip, start: number, end: number): string[] {
    const duration = Math.min(clip.duration, end) - start;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || duration <= 0) throw new Error("Invalid trim range");
    return [
        "-ss", seconds(start), "-i", clip.path, "-t", seconds(duration),
        "-map", `0:${clip.video}`, ...(clip.audio === undefined ? [] : ["-map", `0:${clip.audio}`]),
    ];
}

export function trimArgs(clip: Clip, start: number, end: number): string[] {
    const duration = Math.min(clip.duration, end) - start;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || duration <= 0) throw new Error("Invalid trim range");
    return [
        "-ss", seconds(start), "-i", clip.path, "-t", seconds(duration),
        "-map", `0:${clip.video}`, ...(clip.audio === undefined ? [] : ["-map", `0:${clip.audio}`]),
        "-vf", "scale='max(2,trunc(iw*sar/2)*2)':'max(2,trunc(ih/2)*2)',setsar=1",
    ];
}

export function mergeArgs(clips: Clip[]): string[] {
    if (clips.length < 2) throw new Error("At least two video clips are required");
    const [first] = clips;
    const width = Math.max(2, Math.round(first.width / 2) * 2);
    const height = Math.max(2, Math.round(first.height / 2) * 2);
    const hasAudio = clips.some((clip) => clip.audio !== undefined);
    const filters: string[] = [];
    const segments: string[] = [];
    for (const [i, clip] of clips.entries()) {
        const duration = seconds(clip.duration);
        const scale = `scale='max(2,trunc(min(${width},${height}*dar)/2)*2)':'max(2,trunc(min(${height},${width}/dar)/2)*2)'`;
        filters.push(`[${i}:${clip.video}]setpts=PTS-STARTPTS,fps=30,${scale},setsar=1,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p,trim=duration=${duration}[v${i}]`);
        segments.push(`[v${i}]`);
        if (hasAudio) {
            const sound = clip.audio === undefined ? "anullsrc=r=48000:cl=stereo" : `[${i}:${clip.audio}]aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo,apad`;
            filters.push(`${sound},atrim=duration=${duration},asetpts=PTS-STARTPTS[a${i}]`);
            segments.push(`[a${i}]`);
        }
    }
    filters.push(`${segments.join("")}concat=n=${clips.length}:v=1:a=${hasAudio ? 1 : 0}[video]${hasAudio ? "[audio]" : ""}`);
    return [
        ...clips.flatMap((clip) => ["-i", clip.path]), "-filter_complex", filters.join(";"),
        "-map", "[video]", ...(hasAudio ? ["-map", "[audio]"] : []),
    ];
}
