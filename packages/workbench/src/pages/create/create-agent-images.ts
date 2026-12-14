import type { CreateAgentItem } from "@workbench/services/create/agent-logs";
import { sessionLogs, type CreateLog, type ImageLog } from "@workbench/services/create/logs";
import type { ImageAsset } from "@workbench/stores/use-asset-store";
import type { ReferenceImage } from "@workbench/types/image";

export type CreateAgentImage = {
    reference: ReferenceImage;
    source: "upload" | "result" | "assistant";
    createdAt: number;
    number?: number;
    batch?: string;
};

export function referenceSource(reference: ReferenceImage) {
    return reference.storageKey || reference.url || reference.dataUrl;
}

export function assetReference(asset: ImageAsset): ReferenceImage {
    const { storageKey, dataUrl, mimeType } = asset.data;
    return { id: asset.id, name: asset.title, type: mimeType, storageKey, dataUrl: storageKey ? undefined : dataUrl };
}

export function generationImageId(logId: string, imageId: string) {
    return `result:${logId}:${imageId}`;
}

export function generationImageNumber(log: ImageLog, id: string, index: number) {
    const slot = log.slots.findIndex((entry) => entry.id === id);
    return (slot < 0 ? index : slot) + 1;
}

export function describeAgentImage({ reference, source, createdAt, number, batch }: CreateAgentImage) {
    return { id: reference.id, name: reference.name, source, createdAt, number, batch };
}

export function collectCreateAgentImages(sessionId: string, items: readonly CreateAgentItem[], logs: CreateLog[]) {
    const records = sessionLogs(logs, sessionId);
    const images = new Map<string, CreateAgentImage>();
    const knownSources = new Set<string>();
    const add = (entry: CreateAgentImage) => {
        const source = referenceSource(entry.reference);
        if (!source || images.has(entry.reference.id) || (entry.source !== "result" && knownSources.has(source))) return;
        images.set(entry.reference.id, entry);
        knownSources.add(source);
    };
    const addUploads = (references: ReferenceImage[] | undefined, createdAt: number) => {
        for (const reference of references ?? []) add({ reference, source: "upload", createdAt });
    };
    for (const log of records) {
        if (log.kind !== "image") continue;
        log.images.forEach((image, index) => {
            const number = generationImageNumber(log, image.id, index);
            const id = generationImageId(log.id, image.id);
            add({
                reference: { id, name: `生成图 ${number}`, type: image.mimeType, storageKey: image.storageKey, dataUrl: image.dataUrl },
                source: "result", createdAt: log.createdAt, number, batch: log.title || log.id,
            });
        });
    }
    for (const item of items) {
        if (item.role === "user") addUploads(item.references, item.createdAt);
        if (item.role === "assistant") for (const reference of item.references ?? []) add({ reference, source: "assistant", createdAt: item.createdAt });
    }
    for (const item of items) if (item.role === "tool") addUploads(item.references, item.createdAt);
    for (const log of records) if (log.kind !== "audio") addUploads(log.references, log.createdAt);
    return [...images.values()].sort((left, right) => right.createdAt - left.createdAt);
}
