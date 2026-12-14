import { blobSha256 } from "@infinite-canvas/shared/utils/sha256";
import { uploadMediaFile } from "@workbench/services/file-storage";
import { saveImageBlob } from "@workbench/services/image-storage";
import { readLayerInput, type ImageResult } from "./image-pack";
import { archiveFile } from "./file-archive";
import type { ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { CanvasNodeType } from "@infinite-canvas/shared/canvas/schema/canvas";
import { registerProjectAsset } from "@workbench/services/projects/assets";

export function archiveImagePack(canvasId: string, node: ReadonlyCanvasNode, image: ImageResult) {
    const pack = image.pack;
    if (!pack || image.status !== "success" || pack.images.some(file => file.status !== "success")) return false;
    return archiveFile(canvasId, node.id, image.id, async previous => {
        // 从 PSD 还原的未修改节点继续使用原资产，移动、打开或直接保存均不新增副本。
        if (!previous && pack.original && JSON.stringify(pack.original) === JSON.stringify(pack.editor)) return;
        const keys = [...pack.images, ...pack.editorFiles ?? []].map(file => [file.id, file.storageKey || file.content]);
        const fingerprint = await blobSha256(new Blob([JSON.stringify([keys, pack.editor, image.naturalWidth, image.naturalHeight])]));
        if (previous?.metadata?.fingerprint === fingerprint) return;
        const signal = new AbortController().signal;
        const title = node.title?.trim() || "生成图片包";
        const { prepareLayerDocument, exportLayersPsd, canvasBlob } = await import("@workbench/components/canvas/layer-editor/document");
        const input = await readLayerInput(pack, image.naturalWidth, image.naturalHeight, title, signal);
        const prepared = await prepareLayerDocument(input, signal);
        const cover = document.createElement("canvas");
        const psd = await exportLayersPsd(prepared.document, prepared.assets, cover);
        const { storageKey, bytes, mimeType } = await uploadMediaFile(psd, "psd");
        const coverKey = await saveImageBlob(await canvasBlob(cover));
        return { kind: "psd", title, fingerprint, data: { storageKey, bytes, mimeType, coverKey, width: cover.width, height: cover.height, format: "psd" } };
    });
}

/** 画布节点上的媒体文件进入资产库，删除画布或生成记录后资产仍保留。 */
export async function registerCanvasNodeAsset(canvasId: string, node: ReadonlyCanvasNode, source = "画布") {
    if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio) return;
    const metadata = node.metadata;
    if (!metadata?.storageKey && !metadata?.content && !metadata?.images?.length) return;
    const kind = node.type === CanvasNodeType.Image ? "image" as const : node.type === CanvasNodeType.Video ? "video" as const : "audio" as const;
    const fallbackMime = kind === "image" ? "image/png" : kind === "video" ? "video/mp4" : "audio/mpeg";
    const title = node.title?.trim() || (kind === "image" ? "画布图片" : kind === "video" ? "画布视频" : "画布音频");
    const register = (image?: { storageKey?: string; content?: string; naturalWidth?: number; naturalHeight?: number; bytes?: number; mimeType?: string }) => registerProjectAsset({
        kind,
        storageKey: image ? image.storageKey : metadata.storageKey,
        url: image ? image.content : metadata.content,
        width: image?.naturalWidth ?? metadata.naturalWidth ?? (kind === "audio" ? 0 : node.width),
        height: image?.naturalHeight ?? metadata.naturalHeight ?? (kind === "audio" ? 0 : node.height),
        bytes: image?.bytes ?? metadata.bytes ?? 0,
        mimeType: image?.mimeType || metadata.mimeType || fallbackMime,
        title,
        source,
        metadata: { source: "canvas", nodeId: node.id, ...(metadata.prompt && { prompt: metadata.prompt }) },
    }, { canvasId }).catch((error) => console.error("[assets] register canvas media", error));
    if (kind === "image" && metadata.images?.some(image => image.pack)) {
        await Promise.all(metadata.images.filter(image => image.status === "success").map(image =>
            image.pack ? archiveImagePack(canvasId, node, image) : register(image)));
        return;
    }
    const results = kind === "image" ? metadata.images?.filter(image => image.status === "success")
        : metadata.mediaResults?.filter(result => result.id !== metadata.primaryMediaId);
    await Promise.all([register(), ...(results ?? []).map((result) => register(result))]);
}

/** 只登记本次命令新增或替换的媒体节点。 */
export function registerChangedCanvasAssets(canvasId: string, before: readonly ReadonlyCanvasNode[], after: readonly ReadonlyCanvasNode[], source = "上传") {
    const known = new Map(before.map((node) => [node.id, node]));
    for (const node of after) if (known.get(node.id)?.metadata !== node.metadata) void registerCanvasNodeAsset(canvasId, node, source);
}
