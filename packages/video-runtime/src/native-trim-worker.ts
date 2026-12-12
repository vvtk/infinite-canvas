import {
    ALL_FORMATS,
    BlobSource,
    Conversion,
    Input,
    Mp4OutputFormat,
    Output,
    Quality,
    StreamTarget,
    type StreamTargetChunk,
} from "mediabunny";

type Request = { type: "trim"; id: string; source: Blob; start: number; end: number };
type Control = { type: "cancel" | "dispose"; id: string };
type Response =
    | { type: "progress"; id: string; value: number }
    | { type: "result"; id: string; buffer: ArrayBuffer }
    | { type: "disposed"; id: string }
    | { type: "error"; id: string; message: string };

const active = new Map<string, { conversion?: Conversion; output?: Output; fileName?: string; canceled?: boolean; cleanup?: () => void; disposeRequested?: boolean }>();
const workerScope = globalThis as unknown as {
    postMessage: (message: Response, transfer?: Transferable[]) => void;
    onmessage: ((event: MessageEvent<Request | Control>) => void) | null;
};

function send(message: Response) {
    workerScope.postMessage(message, message.type === "result" ? [message.buffer] : []);
}

async function run(request: Extract<Request, { type: "trim" }>) {
    const state = {} as { conversion?: Conversion; output?: Output; fileName?: string; canceled?: boolean; cleanup?: () => void; disposeRequested?: boolean };
    active.set(request.id, state);
    let writable: { write(value: unknown): Promise<void>; close(): Promise<void>; abort(): Promise<void> } | undefined;
    const storage = navigator.storage as StorageManager & { getDirectory?: () => Promise<{ getFileHandle(name: string, options?: { create?: boolean }): Promise<{ createWritable(): Promise<{ write(value: unknown): Promise<void>; close(): Promise<void>; abort(): Promise<void> }>; getFile(): Promise<File> }>; removeEntry(name: string): Promise<void> }> };
    let input: Input | undefined;
    let failure: string | undefined;
    try {
        if (!storage.getDirectory) throw new Error("OPFS 不可用");
        const root = await storage.getDirectory();
        state.fileName = `video-trim-${request.id}.mp4`;
        const handle = await root.getFileHandle(state.fileName, { create: true });
        writable = await handle.createWritable();
        const target = new StreamTarget(new WritableStream<StreamTargetChunk>({
            write: (chunk) => writable!.write({ type: "write", position: chunk.position, data: chunk.data }),
            close: () => writable!.close(),
            abort: () => writable!.abort(),
        }), { chunked: true });
        input = new Input({ source: new BlobSource(request.source), formats: ALL_FORMATS });
        if (!await input.canRead()) throw new Error("Mediabunny 无法读取视频格式");
        const video = await input.getPrimaryVideoTrack();
        if (!video) throw new Error("视频轨道不可用");
        const duration = await input.computeDuration([video]);
        if (!(request.start >= 0) || !(request.end > request.start) || request.end > duration + 0.001) throw new Error("视频裁剪区间无效");
        const audio = await input.getPrimaryAudioTrack();
        state.output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
        state.conversion = await Conversion.init({
            input,
            output: state.output,
            tracks: "primary",
            trim: { start: request.start, end: request.end },
            copy: { mode: "preferred", shiftTolerance: 0, boundaryPolicy: "shrink", boundaryTolerance: 0 },
            video: { codec: "avc", quality: new Quality("high"), hardwareAcceleration: "prefer-hardware" },
            audio: audio ? { codec: "aac", quality: new Quality("high"), forceTranscode: false } : { discard: true },
            showWarnings: false,
        });
        if (state.canceled) throw new Error("原生裁剪已取消");
        if (!state.conversion.isValid || !state.conversion.utilizedTracks.some((track) => track === video)) throw new Error("Mediabunny 无法生成可播放视频");
        if (audio && !state.conversion.utilizedTracks.some((track) => track === audio)) throw new Error("原音轨无法保留");
        state.conversion.onProgress = (value) => send({ type: "progress", id: request.id, value });
        await state.conversion.execute();
        await state.output.finalize();
        const file = await handle.getFile();
        if (!file.size) throw new Error("原生裁剪输出为空");
        send({ type: "result", id: request.id, buffer: await file.arrayBuffer() });
        await new Promise<void>((resolve) => { state.cleanup = resolve; });
    } catch (error) {
        failure = error instanceof Error ? error.message : "原生裁剪失败";
    } finally {
        active.delete(request.id);
        input?.dispose();
        if (writable && state.output?.state !== "finalized") await writable.abort().catch(() => {});
        if (state.fileName && storage.getDirectory) await storage.getDirectory().then((root) => root.removeEntry(state.fileName!)).catch(() => {});
        if (state.disposeRequested) send({ type: "disposed", id: request.id });
        if (failure) send({ type: "error", id: request.id, message: failure });
    }
}

workerScope.onmessage = (event: MessageEvent<Request | Control>) => {
    const request = event.data;
    if (request.type === "cancel") {
        const state = active.get(request.id);
        if (!state) return;
        state.canceled = true;
        if (state.conversion) void state.conversion.cancel();
        else if (state?.output) void state.output.cancel();
        return;
    }
    if (request.type === "dispose") {
        const state = active.get(request.id);
        if (state) {
            state.disposeRequested = true;
            state.cleanup?.();
        }
        return;
    }
    void run(request);
};
