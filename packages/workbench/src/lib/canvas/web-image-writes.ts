import type { CanvasNodeData, CanvasNodeImage, CanvasWebImageWrite } from "@infinite-canvas/shared/canvas/schema/canvas";
import { nanoid } from "nanoid";
import { imageBlobDimensions } from "@workbench/services/image-storage";
import { storage } from "@workbench/services/storage/runtime";
import { imageMetadata } from "./canvas-node-factory";
import { mergeImageResults } from "./node-media-results";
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
    let next: CanvasNodeData = { ...node, metadata: { ...node.metadata, webImageWrites: undefined } };
    for (const [index, write] of current.entries()) {
        const image = results[index];
        const slot = next.metadata?.images?.find((item) => item.id === write.slotId);
        if (!image) {
            if (slot) next = mergeImageResults(next, [{ ...slot, status: "error", errorDetails: missingWebImageResult }], slot.id, write.kind === "retry");
            continue;
        }
        if (write.kind === "self") {
            next = { ...next, metadata: { ...next.metadata, ...imageMetadata(image), errorDetails: undefined } };
            continue;
        }
        const restored: CanvasNodeImage = {
            ...slot, id: slot?.id ?? next.metadata?.primaryImageId ?? write.storageKey, content: "", status: "success", errorDetails: undefined,
            storageKey: image.storageKey, naturalWidth: image.width, naturalHeight: image.height, bytes: image.bytes, mimeType: image.mimeType,
        };
        next = mergeImageResults(next, [restored], slot?.id, write.kind === "retry");
    }
    if (current.length) {
        const hasResult = Boolean(next.metadata?.storageKey || next.metadata?.content);
        next = { ...next, metadata: { ...next.metadata, imageReplaceIds: undefined,
            status: hasResult ? "success" : "error", errorDetails: hasResult ? undefined : missingWebImageResult } };
    }
    return next;
}

export function restoreWebImageWrites(projectId: string, nodes: CanvasNodeData[], signal: AbortSignal) {
    return Promise.all(nodes.map((node) => restoreNode(projectId, node, signal)));
}
