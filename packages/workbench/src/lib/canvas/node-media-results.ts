import { nanoid } from "nanoid";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeImage, type CanvasNodeMediaResult, type CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";
import { fitNodeSize, resizeMediaFrame } from "./canvas-node-size";
import { NODE_DEFAULT_SIZE } from "@infinite-canvas/shared/canvas/schema/node-specs";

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

/** 每次请求复用首张的槽位，其余结果紧随其后；任务恢复复用相同的结果 ID。 */
export function imageResultSlots(node: CanvasNodeData, count: number, slotId?: string, taskId?: string): CanvasNodeImage[] {
    const firstId = slotId ?? node.metadata?.primaryImageId ?? taskId ?? nanoid();
    const slot = node.metadata?.images?.find((image) => image.id === firstId);
    return Array.from({ length: count }, (_, index): CanvasNodeImage => ({
        ...(index === 0 ? slot : undefined),
        id: index === 0 ? firstId : taskId ? `${taskId}:${index}` : nanoid(),
        generation: slot?.generation,
        status: "loading", errorDetails: undefined,
        content: index === 0 ? slot?.content ?? "" : "",
        storageKey: index === 0 ? slot?.storageKey : undefined,
        naturalWidth: index === 0 ? slot?.naturalWidth ?? 0 : 0,
        naturalHeight: index === 0 ? slot?.naturalHeight ?? 0 : 0,
        bytes: index === 0 ? slot?.bytes ?? 0 : 0,
        mimeType: index === 0 ? slot?.mimeType ?? "" : "",
    }));
}

/** 只替换当前请求的槽位，保留其他请求、旧主图以及结果在组内的顺序。 */
export function mergeImageResults(node: CanvasNodeData, results: CanvasNodeImage[], slotId = results[0]?.id, retry = false): CanvasNodeData {
    if (!results.length) return node;
    const metadata = node.metadata ?? {};
    const ids = new Set(results.map((image) => image.id));
    const previous = metadata.images ?? [];
    const images = previous.some((image) => image.id === slotId)
        ? previous.flatMap((image) => image.id === slotId ? results : ids.has(image.id) ? [] : [image])
        : [...previous.filter((image) => !ids.has(image.id)), ...results];
    const first = results.find((image) => image.status === "success");
    let next: CanvasNodeData = { ...node, metadata: { ...metadata, images } };
    if (first && metadata.imageReplaceIds?.length) next = replaceImageGroup(next, first);
    const current = next.metadata!;
    const primary = current.images?.find((image) => image.id === current.primaryImageId);
    const selected = first && (current.primaryImageId === slotId || retry && !current.primaryImageId || !(current.storageKey || current.content)) ? first : primary;
    const status = current.images?.some((image) => image.status === "loading") ? "loading" : first || current.storageKey || current.content ? "success" : "error";
    next = { ...next, metadata: { ...current, status, errorDetails: status === "error" ? results[0].errorDetails : undefined } };
    if (!selected || selected.status !== "success" || !ids.has(selected.id)) return next;
    const { content, storageKey, naturalWidth, naturalHeight, bytes, mimeType } = selected;
    const size = retry ? { width: node.width, height: node.height } : NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const edge = Math.max(size.width, size.height);
    return {
        ...next,
        ...(!metadata.freeResize && resizeMediaFrame(next, fitNodeSize(naturalWidth, naturalHeight, retry ? edge : size.width, retry ? edge : size.height))),
        metadata: { ...next.metadata, ...selected.generation, content, storageKey, naturalWidth, naturalHeight, bytes, mimeType, primaryImageId: selected.id },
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
