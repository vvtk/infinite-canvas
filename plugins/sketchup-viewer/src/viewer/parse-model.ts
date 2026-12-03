import workerScript from "sketchup:worker";

const loadingError = "无法启动 SketchUp 模型解析器";

export const isGlb = (name: string) => /\.glb$/i.test(name);
export const isModelFile = (name: string) => /\.(skp|glb)$/i.test(name);

export async function readModel(file: Blob, name: string, signal: AbortSignal): Promise<ArrayBuffer> {
    if (!isGlb(name)) return parseSketchUp(file, signal);
    const bytes = await file.arrayBuffer();
    signal.throwIfAborted();
    const header = new DataView(bytes);
    if (bytes.byteLength < 12 || header.getUint32(0, true) !== 0x46546c67 ||
        header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== bytes.byteLength) {
        throw new Error("无法打开此 .glb 文件，请选择有效的 GLB 2.0 文件");
    }
    return bytes;
}

function parseSketchUp(file: Blob, signal: AbortSignal): Promise<ArrayBuffer> {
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
