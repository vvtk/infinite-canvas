import { isChatImageKey } from "@infinite-canvas/shared/chat";
import { createImageThumbnail } from "@workbench/lib/image-thumbnail";
import { blobToDataUrl, readImageBlob } from "../image-storage";
import { LocalAgentError } from "./local";

export type VisionSource = "upload" | "history" | "project" | "document" | "cad" | "sketchup" | "canvas" | "supplement" | "tool";
type ImageInput = Blob | Uint8Array | ArrayBuffer | string | URL;

export class VisionError extends LocalAgentError {
    constructor() { super("图片读取或压缩失败，本次发送已停止。请检查原图或重新添加附件，已完成的操作不会自动重试。"); }
}

export function toolImageSource(name: string): VisionSource {
    if (name.startsWith("sketchup_")) return "sketchup";
    if (name.startsWith("autocad_")) return "cad";
    if (name === "canvas_view_image") return "canvas";
    if (name === "view_document") return "document";
    if (name === "view_session_image") return "history";
    if (name === "view_project_image") return "project";
    return "tool";
}

// 不把任意存储键当作远程地址或 Base64。仅在模型输入副本中使用此引用。
export function visionKey(key: string) {
    return isChatImageKey(key) ? key : `canvas-image:${encodeURIComponent(key)}`;
}

async function original(input: Exclude<ImageInput, URL>, mediaType: string, signal?: AbortSignal) {
    if (input instanceof Blob) return input;
    if (typeof input !== "string") return new Blob([input instanceof ArrayBuffer ? input : new Uint8Array(input)], { type: mediaType });
    if (input.startsWith("canvas-image:")) return readImageBlob(decodeURIComponent(input.slice(13)), undefined, { signal });
    if (isChatImageKey(input)) return readImageBlob(input, undefined, { signal });
    if (/^(https?:|blob:)/i.test(input)) return readImageBlob(undefined, input, { signal });
    if (input.startsWith("data:")) return (await fetch(input, { signal })).blob();
    return new Blob([Uint8Array.from(atob(input), c => c.charCodeAt(0))], { type: mediaType });
}

// 每次运行独占缓存；不同尺寸的查看请求不能互相替代。只缓存模型副本，不写回素材和会话。
export class AgentVision {
    private readonly copies = new Map<number, Map<ImageInput, Promise<string>>>();

    async image(input: unknown, mediaType: string, source: VisionSource, signal?: AbortSignal) {
        signal?.throwIfAborted();
        if (input && typeof input === "object" && "type" in input) {
            if (input.type === "data" && "data" in input) input = input.data;
            else if (input.type === "url" && "url" in input) input = input.url;
        }
        const key = input instanceof URL ? input.href : input;
        if (typeof key !== "string" && !(key instanceof Blob || key instanceof Uint8Array || key instanceof ArrayBuffer)) throw new VisionError();
        const edge = source === "sketchup" ? 1600 : source === "canvas" ? 1024 : 2048;
        let cache = this.copies.get(edge);
        if (!cache) this.copies.set(edge, cache = new Map());
        let copy = cache.get(key);
        if (!copy) {
            copy = (async () => {
                const blob = await original(key, mediaType, signal);
                signal?.throwIfAborted();
                const image = await createImageThumbnail(blob, edge, "image/webp", 0.85, true);
                if (!image) throw new VisionError();
                return blobToDataUrl(image);
            })();
            cache.set(key, copy);
        }
        try {
            const url = await copy;
            signal?.throwIfAborted();
            return url;
        } catch {
            cache.delete(key);
            signal?.throwIfAborted();
            throw new VisionError();
        }
    }
}
