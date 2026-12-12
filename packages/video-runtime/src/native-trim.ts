export type NativeTrimProgress = (progress: number) => void;
export type NativeTrimResult = { blob: Blob; dispose: () => Promise<void> };

type WorkerMessage =
    | { type: "progress"; id: string; value: number }
    | { type: "result"; id: string; buffer: ArrayBuffer }
    | { type: "error"; id: string; message: string };

function isAbort(error: unknown, signal: AbortSignal) {
    return signal.aborted || error instanceof DOMException && error.name === "AbortError";
}

export async function editCanvasVideoNative(source: Blob, start: number, end: number, signal: AbortSignal, onProgress?: NativeTrimProgress): Promise<NativeTrimResult> {
    if (!source.size || !(end > start) || start < 0) throw new Error("Video trim range is invalid");
    if (typeof Worker === "undefined") throw new Error("Worker 不可用");
    const worker = new Worker(new URL("./native-trim-worker.ts", import.meta.url), { type: "module" });
    const id = crypto.randomUUID();
    let finished = false;
    let cancelRequested = false;
    let disposal: Promise<void> | undefined;
    let resolveDisposal: (() => void) | undefined;
    const dispose = () => {
        if (disposal) return disposal;
        disposal = new Promise<void>((resolve) => { resolveDisposal = resolve; });
        worker.postMessage({ type: "dispose", id });
        return disposal;
    };
    const result = new Promise<NativeTrimResult>((resolve, reject) => {
        const abort = () => {
            if (finished || cancelRequested) return;
            cancelRequested = true;
            worker.postMessage({ type: "cancel", id });
            reject(signal.reason);
        };
        signal.addEventListener("abort", abort, { once: true });
        worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
            const message = event.data;
            if (message.id !== id) return;
            if (cancelRequested) { finished = true; worker.terminate(); return; }
            if (message.type === "progress") { onProgress?.(message.value); return; }
            if (message.type === "disposed") {
                finished = true;
                worker.terminate();
                resolveDisposal?.();
                return;
            }
            finished = true;
            signal.removeEventListener("abort", abort);
            worker.onmessage = null;
            if (message.type === "error") { worker.terminate(); reject(new Error(message.message)); return; }
            const blob = new Blob([message.buffer], { type: "video/mp4" });
            worker.terminate();
            resolve({ blob, dispose });
        };
        worker.onerror = (event) => {
            if (finished) return;
            finished = true;
            signal.removeEventListener("abort", abort);
            worker.terminate();
            reject(new Error(event.message || "原生裁剪 Worker 失败"));
        };
        worker.postMessage({ type: "trim", id, source, start, end });
    });
    try { return await result; }
    catch (error) { if (isAbort(error, signal)) throw signal.reason; throw error; }
}
