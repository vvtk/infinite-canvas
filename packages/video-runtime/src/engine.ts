import { FFmpeg, FFFSType } from "@ffmpeg/ffmpeg";
import { canCopyTrim, copyEncoder, encoder, mergeArgs, probe, trimArgs, trimCopyArgs, type VideoEdit } from "./plan.ts";
import { createVideoEncoderAssets, type EncoderAssets } from "./encoder-assets.ts";

export async function editCanvasVideo(edit: VideoEdit, signal: AbortSignal, onPhase: (phase: "loading" | "encoding") => void, sourcesConfig: EncoderAssets): Promise<Blob> {
    const sources = edit.kind === "trim" ? [edit.source] : edit.sources;
    if (!sources.length || sources.some((source) => !source.size) || (edit.kind === "merge" && sources.length < 2)) throw new Error("Video inputs are missing");
    return encodeCanvasVideo(sources, signal, onPhase, sourcesConfig, async (ffmpeg, paths) => {
        const clips: Awaited<ReturnType<typeof probe>>[] = [];
        for (const path of paths) clips.push(await probe(ffmpeg, path));
        if (edit.kind === "trim") {
            const clip = clips[0];
            return canCopyTrim(clip, edit.start)
                ? { args: trimCopyArgs(clip, edit.start, edit.end), encoder: copyEncoder }
                : { args: trimArgs(clip, edit.start, edit.end) };
        }
        return mergeArgs(clips);
    });
}

// One worker per export; both simple edits and timelines share its lifetime and asset cleanup.
type EncodePlan = string[] | { args: string[]; encoder?: readonly string[] };

export async function encodeCanvasVideo(sources: Blob[], signal: AbortSignal, onPhase: (phase: "loading" | "encoding") => void, sourcesConfig: Parameters<typeof createVideoEncoderAssets>[0], plan: (ffmpeg: FFmpeg, paths: string[]) => Promise<EncodePlan>): Promise<Blob> {
    if (!sources.length || sources.some(source => !source.size)) throw new Error("Video inputs are missing");
    signal.throwIfAborted();
    const ffmpeg = new FFmpeg();
    let assets: Awaited<ReturnType<typeof createVideoEncoderAssets>> | undefined;
    let lastLog = "";
    ffmpeg.on("log", ({ message }) => { lastLog = message; });
    const cancel = () => ffmpeg.terminate();
    signal.addEventListener("abort", cancel, { once: true });
    try {
        onPhase("loading");
        assets = await createVideoEncoderAssets(sourcesConfig, signal);
        signal.throwIfAborted();
        await ffmpeg.load(assets.config, { signal });
        signal.throwIfAborted();
        const blobs = sources.map((data, i) => ({ name: `clip-${i}${data.type === "image/png" ? ".png" : ""}`, data }));
        await ffmpeg.createDir("/inputs");
        if (!await ffmpeg.mount(FFFSType.WORKERFS, { blobs }, "/inputs")) throw new Error("Cannot mount the video files");
        const planned = await plan(ffmpeg, blobs.map(({ name }) => `/inputs/${name}`));
        const args = Array.isArray(planned) ? planned : planned.args;
        const codecArgs = Array.isArray(planned) ? encoder : planned.encoder ?? encoder;
        signal.throwIfAborted();
        onPhase("encoding");
        const result = await ffmpeg.exec([...args, ...codecArgs, "output.mp4"]);
        signal.throwIfAborted();
        if (result !== 0) throw new Error("Video encoding failed");
        const output = await ffmpeg.readFile("output.mp4");
        if (typeof output === "string" || !output.byteLength) throw new Error("The video export is empty");
        // Some containers have headers even if no frame fell within the requested interval.
        await probe(ffmpeg, "output.mp4");
        const bytes = output.buffer as ArrayBuffer;
        const videoBytes = output.byteOffset === 0 && output.byteLength === bytes.byteLength ? bytes : bytes.slice(output.byteOffset, output.byteOffset + output.byteLength);
        return new Blob([videoBytes], { type: "video/mp4" });
    } catch (error) {
        if (!signal.aborted && lastLog && error instanceof Error) throw new Error(`${error.message}: ${lastLog}`, { cause: error });
        throw error;
    } finally {
        signal.removeEventListener("abort", cancel);
        ffmpeg.terminate();
        assets?.dispose();
    }
}
