import workerScript from "cadcraft:ezdxf-worker";
import wheelURL from "cadcraft:ezdxf-wheel";
import type { CadFile } from "../editor/protocol";
import { readDxfText } from "./dxf";
import type { EntityRef, Geometry } from "./geometry";
import type { MaterialSizeCheck, ResolvedMaterialPlacement } from "./material-library";

type Request = { kind: "generate"; recipe: string; units: number; source: string | null; placements?: ResolvedMaterialPlacement[] }
    | { kind: "geometry"; source: string; refs: EntityRef[] };
type Reply = { bytes: ArrayBuffer; sizeChecks: MaterialSizeCheck[] } | { geometry: Geometry } | { error: string; fatal?: boolean };

export function createEzdxfRuntime() {
    let worker: Worker | undefined;
    let busy = false;
    let closed = false;

    function terminate() {
        worker?.terminate();
        worker = undefined;
    }

    async function execute(request: Request, signal: AbortSignal) {
        signal.throwIfAborted();
        if (closed || busy) throw new Error("当前 ezdxf 运行环境不可用或正在处理请求。");
        busy = true;
        try {
            let wheel: ArrayBuffer | undefined;
            if (!worker) {
                const response = await fetch(wheelURL, { signal });
                if (!response.ok) throw new Error(`读取 ezdxf 插件资源失败 (${response.status})`);
                wheel = await response.arrayBuffer();
                signal.throwIfAborted();
                if (closed) throw new Error("ezdxf 运行环境已关闭。");
                const url = URL.createObjectURL(new Blob([workerScript], { type: "text/javascript" }));
                try { worker = new Worker(url, { type: "module" }); }
                finally { URL.revokeObjectURL(url); }
            }
            const current = worker;
            return await new Promise<Reply>((resolve, reject) => {
                const cleanup = () => {
                    signal.removeEventListener("abort", abort);
                    current.onmessage = current.onerror = current.onmessageerror = null;
                };
                const abort = () => {
                    cleanup();
                    terminate();
                    reject(signal.reason);
                };
                const fail = () => {
                    cleanup();
                    terminate();
                    reject(new Error("无法运行 ezdxf 进程。"));
                };
                signal.addEventListener("abort", abort, { once: true });
                current.onerror = fail;
                current.onmessageerror = fail;
                current.onmessage = ({ data }: MessageEvent<Reply>) => {
                    cleanup();
                    if ("error" in data && data.fatal) terminate();
                    resolve(data);
                };
                try { current.postMessage({ ...request, wheel }, wheel ? [wheel] : []); }
                catch { fail(); }
            });
        } finally {
            busy = false;
        }
    }

    return {
        dispose() { closed = true; terminate(); },
        async generateDxf(recipe: string, units: number, signal: AbortSignal, file?: CadFile, placements?: ResolvedMaterialPlacement[]) {
            const source = file ? readDxfText(file.bytes) : null;
            if (file && source === null) throw new Error("仅可向文本 DXF 追加绘图配方。");
            const result = await execute({ kind: "generate", recipe, units, source, placements }, signal);
            if ("bytes" in result) return result;
            throw new Error("error" in result ? result.error : "ezdxf 未返回图纸。");
        },
        async readGeometry(source: string, refs: EntityRef[], signal: AbortSignal) {
            const result = await execute({ kind: "geometry", source, refs }, signal);
            if ("geometry" in result) return result.geometry;
            throw new Error("error" in result ? result.error : "ezdxf 未返回几何。");
        },
    };
}
