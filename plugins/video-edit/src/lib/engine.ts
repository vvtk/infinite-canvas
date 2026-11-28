import { FFmpeg, FFFSType } from "@ffmpeg/ffmpeg";
import workerAsset from "video-edit:worker";
import coreAsset from "video-edit:core";
import wasmAsset from "video-edit:wasm";
import { encoder, mergeArgs, probe, trimArgs, type VideoEdit } from "./plan";
import { createVideoEncoderAssets } from "./encoder-assets";

// One worker per export: terminating it also releases the mounted inputs and WASM filesystem.
export async function editCanvasVideo(edit: VideoEdit, signal: AbortSignal, onPhase: (phase: "loading" | "encoding") => void): Promise<Blob> {
    const sources = edit.kind === "trim" ? [edit.source] : edit.sources;
    if (!sources.length || sources.some((source) => !source.size) || (edit.kind === "merge" && sources.length < 2)) throw new Error("Video inputs are missing");
    signal.throwIfAborted();
    const ffmpeg = new FFmpeg();
    let assets: Awaited<ReturnType<typeof createVideoEncoderAssets>> | undefined;
    let lastLog = "";
    ffmpeg.on("log", ({ message }) => { lastLog = message; });
    const cancel = () => ffmpeg.terminate();
    signal.addEventListener("abort", cancel, { once: true });
    try {
        onPhase("loading");
        assets = await createVideoEncoderAssets({ classWorkerURL: workerAsset, coreURL: coreAsset, wasmURL: wasmAsset }, signal);
        signal.throwIfAborted();
        await ffmpeg.load(assets.config, { signal });
        signal.throwIfAborted();
        const blobs = sources.map((data, i) => ({ name: `clip-${i}`, data }));
        await ffmpeg.createDir("/inputs");
        if (!await ffmpeg.mount(FFFSType.WORKERFS, { blobs }, "/inputs")) throw new Error("Cannot mount the video files");
        const clips: Awaited<ReturnType<typeof probe>>[] = [];
        for (const { name } of blobs) clips.push(await probe(ffmpeg, `/inputs/${name}`));
        const args = edit.kind === "trim" ? trimArgs(clips[0], edit.start, edit.end) : mergeArgs(clips);
        onPhase("encoding");
        const result = await ffmpeg.exec([...args, ...encoder, "output.mp4"]);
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
