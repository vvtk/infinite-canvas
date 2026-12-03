import { CanvasNodeType, type CanvasNodeData, type CanvasNodeImage, type CanvasNodeMetadata, type CanvasWebImageWrite } from "@infinite-canvas/shared/canvas/schema/canvas";
import { NODE_DEFAULT_SIZE } from "@infinite-canvas/shared/canvas/schema/node-specs";
import { nanoid } from "nanoid";
import { imageBlobDimensions } from "@workbench/services/image-storage";
import { storage } from "@workbench/services/storage/runtime";
import { imageMetadata } from "./canvas-node-factory";
import { fitNodeSize, resizeMediaFrame } from "./canvas-node-size";
import { replaceImageGroup } from "./node-media-results";
import type { CanvasSession } from "./canvas-session";

export const missingWebImageResult = "未收到图片结果，可检查渠道记录后再重试。";

export function reserveWebImageWrite(session: CanvasSession, nodeId: string, kind: CanvasWebImageWrite["kind"], slotId?: string): CanvasWebImageWrite | undefined {
    if (storage.kind !== "browser" || session.tutorial) return;
    return { projectId: session.projectId, nodeId, storageKey: `image:${nanoid()}`, kind, slotId };
}

export function pendingWebImageWrite(node: CanvasNodeData, write: CanvasWebImageWrite) {
    if (node.id !== write.nodeId || !node.metadata?.webImageWrites?.some((entry) => entry.storageKey === write.storageKey)) return false;
    return write.slotId === undefined ? node.metadata.status === "loading" : node.metadata.images?.some((slot) => slot.id === write.slotId && slot.status === "loading");
}

export function clearWebImageWrite(node: CanvasNodeData, write: CanvasWebImageWrite): CanvasNodeData {
    const writes = node.metadata?.webImageWrites;
    const remaining = writes?.filter((entry) => entry.storageKey !== write.storageKey);
    if (!remaining || remaining.length === writes?.length) return node;
    return { ...node, metadata: { ...node.metadata, webImageWrites: remaining.length ? remaining : undefined } };
}

async function restoreNode(projectId: string, node: CanvasNodeData, signal: AbortSignal): Promise<CanvasNodeData> {
    const writes = node.metadata?.webImageWrites;
    if (!writes?.length) return node;
    const current = writes.filter((write) => write.projectId === projectId && pendingWebImageWrite(node, write));
    const results = await Promise.all(current.map(async (write) => {
        try {
            const blob = await storage.images.getItem<Blob>(write.storageKey);
            if (!blob) return;
            const size = await imageBlobDimensions(blob, signal);
            return { ...size, storageKey: write.storageKey, bytes: blob.size, mimeType: blob.type };
        } catch (error) {
            if (!signal.aborted) console.error("[canvas] 恢复生成图片失败", error);
        }
    }));
    signal.throwIfAborted();
    let metadata: CanvasNodeMetadata = { ...node.metadata, webImageWrites: undefined };
    let next: CanvasNodeData = { ...node, metadata };
    for (const [index, write] of current.entries()) {
        const image = results[index];
        const slot = metadata.images?.find((item) => item.id === write.slotId);
        if (!image) {
            if (slot) metadata.images = metadata.images?.map((item) => item === slot ? { ...item, status: "error", errorDetails: missingWebImageResult } : item);
            continue;
        }
        if (write.kind === "self") {
            Object.assign(metadata, imageMetadata(image), { errorDetails: undefined });
            continue;
        }
        const restored: CanvasNodeImage = {
            ...slot, id: slot?.id ?? metadata.primaryImageId ?? write.storageKey, content: "", status: "success", errorDetails: undefined,
            storageKey: image.storageKey, naturalWidth: image.width, naturalHeight: image.height, bytes: image.bytes, mimeType: image.mimeType,
        };
        if (write.kind === "generate" && slot && metadata.imageReplaceIds?.length) {
            next = replaceImageGroup(next, restored);
            metadata = next.metadata!;
            continue;
        }
        const images = metadata.images ?? [];
        metadata.images = images.some((item) => item.id === restored.id) ? images.map((item) => item.id === restored.id ? restored : item) : [...images, restored];
        if (metadata.storageKey || metadata.content) {
            if (write.kind !== "retry" || (slot && slot.id !== metadata.primaryImageId)) continue;
        }
        const edge = write.kind === "retry" && slot ? Math.max(next.width, next.height) : undefined;
        const { width, height } = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
        const size = edge && metadata.freeResize ? next : fitNodeSize(image.width, image.height, edge ?? width, edge ?? height);
        next = { ...next, type: CanvasNodeType.Image, ...resizeMediaFrame(next, size) };
        if (write.kind === "retry" && restored.generation) Object.assign(metadata, restored.generation);
        Object.assign(metadata, imageMetadata(image), { primaryImageId: restored.id, errorDetails: undefined });
    }
    metadata.imageReplaceIds = undefined;
    if (current.length) {
        const hasResult = Boolean(metadata.storageKey || metadata.content);
        metadata.status = hasResult ? "success" : "error";
        metadata.errorDetails = hasResult ? undefined : missingWebImageResult;
    }
    return next;
}

export function restoreWebImageWrites(projectId: string, nodes: CanvasNodeData[], signal: AbortSignal) {
    return Promise.all(nodes.map((node) => restoreNode(projectId, node, signal)));
}
