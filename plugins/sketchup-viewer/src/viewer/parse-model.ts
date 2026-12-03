import workerScript from "sketchup:worker";

const loadingError = "无法启动 SketchUp 模型解析器";

export function parseModel(file: Blob, signal: AbortSignal): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const url = URL.createObjectURL(new Blob([workerScript], { type: "text/javascript" }));
        let worker: Worker;
        try {
            worker = new Worker(url);
        } finally {
            URL.revokeObjectURL(url);
        }
        const cleanup = () => {
            worker.terminate();
            signal.removeEventListener("abort", abort);
        };
        const abort = () => {
            cleanup();
            reject(signal.reason);
        };
        const fail = () => {
            cleanup();
            reject(new Error(loadingError));
        };
        signal.addEventListener("abort", abort, { once: true });
        worker.onerror = fail;
        worker.onmessageerror = fail;
        worker.onmessage = ({ data }: MessageEvent<{ glb: ArrayBuffer } | { error: string }>) => {
            cleanup();
            if ("error" in data) reject(new Error(data.error));
            else resolve(data.glb);
        };
        try {
            worker.postMessage(file);
        } catch {
            fail();
        }
    });
}
