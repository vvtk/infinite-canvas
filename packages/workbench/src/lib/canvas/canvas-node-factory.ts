import { NODE_DEFAULT_SIZE, STANDARD_NODE_SIZE } from "@infinite-canvas/shared/canvas/schema/node-specs";
import { getNodeSpec } from "@workbench/constant/canvas";
import { nodeSizeFromRatio, resizeMediaFrame } from "@workbench/lib/canvas/canvas-node-size";
import { useCanvasPreferencesStore } from "@workbench/stores/use-canvas-preferences-store";
import type { AiConfig } from "@workbench/stores/use-config-store";
import type { UploadedImage } from "@workbench/services/image-storage";
import type { UploadedFile } from "@workbench/services/file-storage";
import type { ReferenceImage } from "@workbench/types/image";
import type { ReferenceVideo } from "@workbench/types/media";
import { CanvasNodeType, type CanvasImageGenerationType, type CanvasMediaReference, type CanvasNodeData, type CanvasNodeMetadata, type CanvasNodeTypeId, type Position } from "@infinite-canvas/shared/canvas/schema/canvas";

export function getCanvasNodeCreationSpec(type: CanvasNodeTypeId) {
    const original = getNodeSpec(type);
    const matches = [CanvasNodeType.Video, CanvasNodeType.Text, CanvasNodeType.Audio].some(kind => kind === type) && useCanvasPreferencesStore.getState().matchNodePanelWidth;
    if (!matches) return original;
    const metadata = type === CanvasNodeType.Video ? { ...original.metadata, keepMediaFrame: true } : original.metadata;
    return { ...original, ...STANDARD_NODE_SIZE, metadata };
}

export function createCanvasNode(type: CanvasNodeTypeId, position: Position, metadata?: CanvasNodeMetadata): CanvasNodeData {
    const spec = getCanvasNodeCreationSpec(type);
    const id = `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    return {
        id,
        type,
        title: spec.title,
        position: {
            x: position.x - spec.width / 2,
            y: position.y - spec.height / 2,
        },
        width: spec.width,
        height: spec.height,
        metadata: { ...spec.metadata, ...metadata },
    };
}

export function mediaOutputPosition(nodes: readonly CanvasNodeData[], sourceNode: CanvasNodeData) {
    const x = sourceNode.position.x + sourceNode.width + 96;
    let y = sourceNode.position.y;
    while (nodes.some((node) => node.id !== sourceNode.id && node.position.x < x + STANDARD_NODE_SIZE.width && node.position.x + node.width > x && node.position.y < y + STANDARD_NODE_SIZE.height && node.position.y + node.height > y)) y += STANDARD_NODE_SIZE.height + 24;
    return { x, y };
}

export function imageMetadata(image: Omit<UploadedImage, "url"> & { url?: string }): CanvasNodeMetadata {
    return { content: image.url, storageKey: image.storageKey, status: "success", naturalWidth: image.width, naturalHeight: image.height, bytes: image.bytes, mimeType: image.mimeType };
}

export function videoMetadata(video: UploadedFile): CanvasNodeMetadata {
    return { content: video.url, storageKey: video.storageKey, status: "success", naturalWidth: video.width, naturalHeight: video.height, bytes: video.bytes, mimeType: video.mimeType || "video/mp4", durationMs: video.durationMs };
}

export function audioMetadata(audio: UploadedFile): CanvasNodeMetadata {
    return { content: audio.url, storageKey: audio.storageKey, status: "success", bytes: audio.bytes, mimeType: audio.mimeType || "audio/mpeg", durationMs: audio.durationMs };
}

export function canvasMediaReferences(kind: CanvasMediaReference["kind"], items: readonly { storageKey?: string; url?: string; dataUrl?: string }[]): CanvasMediaReference[] {
    const references: CanvasMediaReference[] = [];
    for (const item of items) {
        if (item.storageKey) references.push({ kind, storageKey: item.storageKey });
        else {
            const url = item.url || item.dataUrl;
            if (url) references.push({ kind, url });
        }
    }
    return references;
}

export function buildImageGenerationMetadata(type: CanvasImageGenerationType, config: AiConfig, count: number, references: ReferenceImage[], videos: ReferenceVideo[] = []): CanvasNodeMetadata {
    return {
        generationType: type,
        model: config.model,
        size: config.size,
        quality: config.quality,
        systemPrompt: config.systemPrompt,
        ...(config.background ? { background: config.background } : {}),
        count,
        references: [...canvasMediaReferences("image", references), ...canvasMediaReferences("video", videos)],
    };
}

export function buildAudioGenerationMetadata(config: AiConfig): CanvasNodeMetadata {
    return {
        model: config.model,
        audioVoice: config.audioVoice,
        audioFormat: config.audioFormat,
        audioSpeed: config.audioSpeed,
        audioInstructions: config.audioInstructions,
    };
}

export function applyNodeConfigPatch(node: CanvasNodeData, patch: Partial<CanvasNodeData["metadata"]>) {
    const safePatch = patch || {};
    const next = { ...node, metadata: { ...node.metadata, ...safePatch } };
    const spec = node.type === CanvasNodeType.Video ? NODE_DEFAULT_SIZE[CanvasNodeType.Video] : NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const size = typeof safePatch.size === "string" && !(node.metadata?.storageKey || node.metadata?.content) ? nodeSizeFromRatio(safePatch.size, spec.width, spec.height) : null;
    return size && (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video) ? { ...next, ...resizeMediaFrame(node, size) } : next;
}
