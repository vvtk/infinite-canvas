export type Size = { width: number; height: number };
export type Progress = { phase: string; backend?: "CPU" | "GPU"; progress?: number };
export type Report = (event: Progress) => void;
export type UpscaleInput = { video: boolean; ai: boolean; blob: Blob; source: Size; output: Size; scale: 2 | 3 | 4 | 8 };
export type UpscaleEvent = Progress | { result: Blob } | { error: string };

export function modelScale(ratio: number) {
    return ([2, 3, 4, 8] as const).find(scale => scale >= ratio) ?? 8;
}

export function runUpscale(input: UpscaleInput, signal: AbortSignal, report: Report) {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./upscale-worker.ts", import.meta.url), { type: "module" });
    let abort: () => void;
    return new Promise<Blob>((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        worker.onerror = () => reject(new Error("处理线程异常退出，请检查本机资源或重新加载应用"));
        worker.onmessage = ({ data }: MessageEvent<UpscaleEvent>) => {
            if ("result" in data) resolve(data.result);
            else if ("error" in data) reject(new Error(data.error));
            else report(data);
        };
        worker.postMessage(input);
    }).finally(() => {
        signal.removeEventListener("abort", abort);
        worker.terminate();
    });
}
