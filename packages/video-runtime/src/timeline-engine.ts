import { encodeCanvasVideo } from "./engine.ts";
import { timelineArgs, type TimelineInput } from "./timeline-plan.ts";
import type { Timeline } from "./timeline.ts";

export async function renderTimelineVideo(timeline: Timeline, media: ReadonlyMap<string, Blob>, overlays: ReadonlyMap<string, Blob>, signal: AbortSignal, onPhase: (phase: "loading" | "encoding") => void, config: Parameters<typeof encodeCanvasVideo>[3]) {
    const sources = [...media.values(), ...overlays.values()];
    return encodeCanvasVideo(sources, signal, onPhase, config, async (ffmpeg, paths) => {
        const inputs = new Map<string, TimelineInput>();
        for (const [index, id] of [...media.keys()].entries()) {
            signal.throwIfAborted();
            await ffmpeg.ffprobe(["-v", "error", "-show_streams", "-of", "json", paths[index], "-o", "timeline-probe.json"]);
            const result = JSON.parse(await ffmpeg.readFile("timeline-probe.json", "utf8") as string) as { streams: { index: number; codec_type: string; disposition?: { attached_pic?: number } }[] };
            await ffmpeg.deleteFile("timeline-probe.json");
            inputs.set(id, { path: paths[index], video: result.streams.find(stream => stream.codec_type === "video" && !stream.disposition?.attached_pic)?.index, audio: result.streams.find(stream => stream.codec_type === "audio")?.index });
        }
        const images = new Map([...overlays.keys()].map((id, index) => [id, paths[media.size + index]]));
        return timelineArgs(timeline, inputs, images);
    });
}
