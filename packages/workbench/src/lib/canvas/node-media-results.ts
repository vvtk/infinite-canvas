import { nanoid } from "nanoid";
import type { CanvasNodeMediaResult, CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";

type MediaFields = Omit<CanvasNodeMediaResult, "id">;

export function mediaResultFields({ content, storageKey, naturalWidth, naturalHeight, bytes, mimeType, durationMs }: MediaFields): MediaFields {
    return { content, storageKey, naturalWidth, naturalHeight, bytes, mimeType, durationMs };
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
