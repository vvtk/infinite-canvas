import { formatOf, type CadAction, type CadEvent } from "./protocol";

export function connectEditor(port: MessagePort, signal: AbortSignal, onEvent: (event: Exclude<CadEvent, { type: "reply" }>) => void) {
    const pending = new Map<string, { resolve(value: unknown): void; reject(error: unknown): void }>();
    let ready = false;
    port.onmessage = ({ data }: MessageEvent<CadEvent>) => {
        if (signal.aborted || !data) return;
        if (data.type === "reply") {
            const request = pending.get(data.id);
            if (data.error !== undefined) request?.reject(new Error(data.error));
            else request?.resolve(data.value);
        } else {
            if (data.type === "ready") ready = true;
            if (data.type === "failed") {
                ready = false;
                for (const request of pending.values()) request.reject(new Error(data.error));
            }
            if (data.type === "save" && (!formatOf(data.file?.name ?? "") || !(data.file.bytes instanceof ArrayBuffer))) return;
            onEvent(data);
        }
    };
    signal.addEventListener("abort", () => {
        port.close();
        for (const request of pending.values()) request.reject(signal.reason);
    }, { once: true });
    return function request<T>(action: CadAction, caller: AbortSignal): Promise<T> {
        const active = AbortSignal.any([signal, caller]);
        active.throwIfAborted();
        if (!ready) return Promise.reject(new Error("CADCraft 尚未就绪"));
        const id = crypto.randomUUID();
        let abort: () => void;
        return new Promise<T>((resolve, reject) => {
            abort = () => reject(active.reason);
            active.addEventListener("abort", abort, { once: true });
            pending.set(id, { resolve: value => resolve(value as T), reject });
            port.postMessage({ id, action });
        }).finally(() => {
            pending.delete(id);
            active.removeEventListener("abort", abort);
        });
    };
}
export type CadRequest = ReturnType<typeof connectEditor>;
