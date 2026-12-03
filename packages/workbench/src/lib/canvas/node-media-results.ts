import { nanoid } from "nanoid";
import type { CanvasNodeData, CanvasNodeImage, CanvasNodeMediaResult, CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";
import { fitNodeSize, resizeMediaFrame } from "./canvas-node-size";

type MediaFields = Omit<CanvasNodeMediaResult, "id">;

export function mediaResultFields({ content, storageKey, naturalWidth, naturalHeight, bytes, mimeType, durationMs }: MediaFields): MediaFields {
    return { content, storageKey, naturalWidth, naturalHeight, bytes, mimeType, durationMs };
}

/** 第一张新图成功写入时，替换旧图片组，并保留同批生成的其他槽位。 */
export function replaceImageGroup(node: CanvasNodeData, image: CanvasNodeImage): CanvasNodeData {
    const metadata = node.metadata!;
    const previous = new Set(metadata.imageReplaceIds);
    const images = metadata.images?.filter((item) => !previous.has(item.id)).map((item) => item.id === image.id ? image : item);
    const { content, storageKey, naturalWidth, naturalHeight, bytes, mimeType } = image;
    const edge = Math.max(node.width, node.height);
    return {
        ...node,
        ...(!metadata.freeResize && resizeMediaFrame(node, fitNodeSize(naturalWidth, naturalHeight, edge, edge))),
        metadata: { ...metadata, content, storageKey, naturalWidth, naturalHeight, bytes, mimeType, images, primaryImageId: image.id, imageReplaceIds: undefined },
    };
}

export function writeMediaResult(metadata: CanvasNodeMetadata = {}, patch: CanvasNodeMetadata): CanvasNodeMetadata {
    const { mediaResults, primaryMediaId, mediaRegenerate } = metadata;
    const next = { ...metadata, ...patch, ...mediaResultFields(patch), mediaRegenerate: undefined };
    if (mediaRegenerate === "overwrite") return { ...next, mediaResults: undefined, primaryMediaId: undefined };
    if (mediaRegenerate === "append" && (metadata.storageKey || metadata.content)) {
        const previous = primaryMediaId ?? nanoid();
        const results = mediaResults ?? [{ id: previous, ...mediaResultFields(metadata) }];
        return {
            ...next, ...mediaResultFields(metadata), primaryMediaId: previous,
            mediaResults: [...results, { id: nanoid(), ...mediaResultFields(patch) }],
        };
    }
    if (!primaryMediaId) return next;
    return { ...next, mediaResults: mediaResults?.map((result) => result.id === primaryMediaId ? { ...mediaResultFields(patch), id: primaryMediaId } : result) };
}
