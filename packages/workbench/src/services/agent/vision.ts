import type { AgentEngineId, AgentVisionReport, VisionSource } from "@infinite-canvas/shared/agent-runtime";
import type { LanguageModelMiddleware } from "ai";
import { isChatImageKey } from "@infinite-canvas/shared/chat";
import { createImageThumbnail } from "@workbench/lib/image-thumbnail";
import { blobToDataUrl, readImageBlob } from "../image-storage";
import { LocalAgentError } from "./local";

type ImageInput = Blob | Uint8Array | ArrayBuffer | string | URL;

export class VisionError extends LocalAgentError {
    constructor(message = "图片读取或压缩失败，本次发送已停止。请检查原图或重新添加附件，已完成的操作不会自动重试。") {
        super(message);
        this.code = "vision";
    }
}

export async function canvasPng(canvas: HTMLCanvasElement) {
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob?.size) throw new VisionError();
    return new Uint8Array(await blob.arrayBuffer());
}

export function toolImageSource(name: string): VisionSource {
    if (name.startsWith("sketchup_")) return "sketchup";
    if (name.startsWith("autocad_") || name.startsWith("cad_")) return "cad";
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
    tooLarge = false;
    submitModelInput?: () => void;
    deduplicated = 0;
    failed = 0;
    private processed = 0;
    private reused = 0;
    private sentImages = 0;
    private originalBytes = 0;
    private copyBytes = 0;
    private base64Bytes = 0;
    private readonly sources: Partial<Record<VisionSource, number>> = {};
    readonly supplied = new Set<string>();
    private readonly copies = new Map<number, Map<ImageInput, Promise<{ url: string; original: number; bytes: number }>>>();

    report(engine: AgentEngineId): AgentVisionReport {
        const { sources, sentImages, originalBytes, copyBytes, base64Bytes, processed, reused, deduplicated, failed, tooLarge } = this;
        return { scope: "workbench-image-input", engine, sources: { ...sources }, sentImages, originalBytes, copyBytes, base64Bytes,
            savedRatio: originalBytes ? 1 - copyBytes / originalBytes : 0, processed, reused, deduplicated, failed, tooLarge };
    }

    // 消息内任一张失败都不会发出。批次只保存计数，交给引擎时才一起计入发送量。
    batch() {
        const pending: { source: VisionSource; original: number; bytes: number; encoded: number }[] = [];
        return {
            // 仅供 Codex 查看工具使用；同一不可变键的并发回执也只附图一次。
            alreadySupplied: (key: string) => {
                if (this.supplied.has(key)) { this.deduplicated++; return true; }
                this.supplied.add(key);
                return false;
            },
            image: async (input: unknown, mediaType: string, source: VisionSource, signal?: AbortSignal) => {
                const { url, original, bytes } = await this.image(input, mediaType, source, signal);
                pending.push({ source, original, bytes, encoded: url.length - url.indexOf(",") - 1 });
                return url;
            },
            submit: () => {
                for (const { source, original, bytes, encoded } of pending) {
                    this.sources[source] = (this.sources[source] ?? 0) + 1;
                    this.sentImages++;
                    this.originalBytes += original;
                    this.copyBytes += bytes;
                    this.base64Bytes += encoded;
                }
                pending.length = 0;
            },
        };
    }

    private async image(input: unknown, mediaType: string, source: VisionSource, signal?: AbortSignal) {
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
                const url = await blobToDataUrl(image);
                if (!url.startsWith(`data:${image.type};base64,`)) throw new VisionError();
                this.processed++;
                return { url, original: blob.size, bytes: image.size };
            })();
            cache.set(key, copy);
        } else this.reused++;
        try {
            const result = await copy;
            signal?.throwIfAborted();
            return result;
        } catch {
            cache.delete(key);
            signal?.throwIfAborted();
            this.failed++;
            throw new VisionError();
        }
    }
}

// 存储键和远程图片由本轮缓存按需读取，避免 SDK 每步先下载一次原件。
export const deferAgentImages = async (requests: unknown[]) => requests.map(() => null);

// SDK 已将输入转换为独立的 provider prompt。只替换这里的文件，不改历史、工具回执或摘要保留的原消息。
export function visionMiddleware(vision: AgentVision, summary = false): LanguageModelMiddleware {
    return {
        async transformParams({ params }) {
            const batch = vision.batch();
            const prompt: typeof params.prompt = [];
            const last = summary ? undefined : params.prompt.findLast(m => m.role === "user");
            const convert = async (file: { data: unknown; mediaType: string }, source: VisionSource) => {
                const url = await batch.image(file.data, file.mediaType, source, params.abortSignal);
                return { type: "file" as const, mediaType: url.slice(5, url.indexOf(";")),
                    data: { type: "data" as const, data: url.slice(url.indexOf(",") + 1) } };
            };
            for (const message of params.prompt) {
                prompt.push(message);
                if (message.role === "system") continue;
                const images = [];
                for (const part of message.content) {
                    if (part.type === "file" && part.mediaType.startsWith("image")) {
                        const tag = part.providerOptions?.canvas;
                        const source = tag?.document ? "document" : tag?.sketchup ? "sketchup" : tag?.project ? "project"
                            : tag?.history || message !== last ? "history" : "upload";
                        Object.assign(part, await convert(part, source));
                    }
                    if (part.type !== "tool-result" || part.output.type !== "content") continue;
                    // Chat Completions 会把工具文件序列化为文本。保留工具配对，图片另作视觉消息。
                    const rest = [];
                    for (const item of part.output.value) {
                        if (item.type === "file" && item.mediaType.startsWith("image")) {
                            images.push(await convert(item, toolImageSource(part.toolName)));
                        } else rest.push(item);
                    }
                    if (rest.length !== part.output.value.length) part.output = rest.length
                        ? { type: "content", value: rest } : { type: "text", value: "查看结果见随附图片。" };
                }
                if (images.length) prompt.push({ role: "user", content: images });
            }
            params.abortSignal?.throwIfAborted();
            vision.submitModelInput = batch.submit;
            return { ...params, prompt };
        },
    };
}
