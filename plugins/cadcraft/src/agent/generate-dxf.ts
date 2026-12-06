import workerScript from "cadcraft:ezdxf-worker";
import wheelURL from "cadcraft:ezdxf-wheel";

import type { CadFile } from "../editor/protocol";
import { readDxfText } from "./dxf";

export async function generateDxf(recipe: string, units: number, signal: AbortSignal, file?: CadFile): Promise<ArrayBuffer> {
    const source = file ? readDxfText(file.bytes) : null;
    if (file && source === null) throw new Error("仅可向文本 DXF 追加绘图配方。");
    const response = await fetch(wheelURL, { signal });
    if (!response.ok) throw new Error(`读取 ezdxf 插件资源失败 (${response.status})`);
    const wheel = await response.arrayBuffer();
    signal.throwIfAborted();
    const url = URL.createObjectURL(new Blob([workerScript], { type: "text/javascript" }));
    let worker: Worker;
    try {
        worker = new Worker(url, { type: "module" });
    } finally {
        URL.revokeObjectURL(url);
    }
    return new Promise((resolve, reject) => {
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
            reject(new Error("无法运行 ezdxf 生成进程。"));
        };
        signal.addEventListener("abort", abort, { once: true });
        worker.onerror = fail;
        worker.onmessageerror = fail;
        worker.onmessage = ({ data }: MessageEvent<{ bytes: ArrayBuffer } | { error: string }>) => {
            cleanup();
            if ("error" in data) reject(new Error(data.error));
            else resolve(data.bytes);
        };
        worker.postMessage({ recipe, units, wheel, source }, [wheel]);
    });
}
