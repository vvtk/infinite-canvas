import { validateDocument, type AgentDocument } from "@infinite-canvas/shared/agent-document";
import { nanoid } from "nanoid";
import { storage } from "@workbench/services/storage/runtime";

export const documentTextLimit = 12000;

export function documentDraft(doc: AgentDocument) {
    return { id: doc.id, name: doc.name, type: doc.mimeType, document: doc };
}

export async function saveDocument(file: File): Promise<AgentDocument> {
    const mimeType = validateDocument(file.name, file.size);
    const id = nanoid(), storageKey = `file:${id}`;
    await storage.media.setItem(storageKey, file.slice(0, file.size, "application/octet-stream"));
    return { id, name: file.name, storageKey, mimeType, bytes: file.size };
}

export async function documentBlob(doc: AgentDocument) {
    const blob = await storage.media.getItem<Blob>(doc.storageKey);
    if (!blob || (doc.bytes !== undefined && doc.bytes !== blob.size)) throw Error("文档原件缺失或大小已改变，请重新添加。");
    validateDocument(doc.name, blob.size);
    return blob;
}
