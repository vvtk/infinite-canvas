import workerScript from "sketchup:worker";
import { isGlb } from "./model-format";
import type { AgentModelRequest, AgentModelResult, ConversionRequest } from "./parse-worker";
import type { SketchUpExport } from "./write-sketchup";

export async function readModel(file: Blob, name: string, signal: AbortSignal): Promise<ArrayBuffer> {
    if (!isGlb(name)) return convert({ format: "glb", file }, signal);
    const bytes = await file.arrayBuffer();
    signal.throwIfAborted();
    const header = new DataView(bytes);
    if (bytes.byteLength < 12 || header.getUint32(0, true) !== 0x46546c67 ||
        header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== bytes.byteLength) {
        throw new Error("无法打开此 .glb 文件，请选择有效的 GLB 2.0 文件");
    }
    return bytes;
}

export function exportSketchUp(model: SketchUpExport, signal: AbortSignal) {
    const buffers = new Set<ArrayBuffer>();
    for (const { positions, indices, uv } of model.parts) {
        buffers.add(positions.buffer);
        buffers.add(indices.buffer);
        if (uv) buffers.add(uv.buffer);
    }
    return convert({ format: "skp", model }, signal, [...buffers]);
}

export function generateAgentGlb(request: AgentModelRequest, signal: AbortSignal) {
    return runWorker<AgentModelResult>(request, signal, response => response);
}

function convert(request: ConversionRequest, signal: AbortSignal, transfer?: Transferable[]) {
    return runWorker<ArrayBuffer>(request, signal, response => response.bytes, transfer);
}

function runWorker<T>(request: ConversionRequest | AgentModelRequest, signal: AbortSignal, result: (response: AgentModelResult) => T, transfer: Transferable[] = []): Promise<T> {
    const loadingError = request.format === "skp" ? "无法启动 SKP 导出，请重试" : request.format === "glb" ? "无法启动 SketchUp 模型解析器" : "无法启动 GLB 生成任务";
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const url = URL.createObjectURL(new Blob([workerScript], { type: "text/javascript" }));
        let worker: Worker;
        try {
            worker = new Worker(url);
        } catch {
            reject(new Error(loadingError));
            return;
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
        worker.onmessage = ({ data }: MessageEvent<AgentModelResult | { error: string }>) => {
            cleanup();
            if ("error" in data) reject(new Error(data.error));
            else resolve(result(data));
        };
        try {
            worker.postMessage(request, transfer);
        } catch {
            fail();
        }
    });
}
