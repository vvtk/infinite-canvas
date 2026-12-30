import { documentAccept, documentMime, messageDocuments, type AgentDocument, type DocumentMessage } from "@infinite-canvas/shared/agent-document";
export { documentAccept, documentMime, messageDocuments, validateDocument, type AgentDocument } from "@infinite-canvas/shared/agent-document";
import { nativeOriginal, nativeSourceDxf } from "./native-resource";
import type { CanvasDocumentOp, CanvasNodeContext, PluginContext, ReadonlyCanvasNode, RunTextAgentInput } from "./types";

export const agentCanvasAttachmentAccept = "image/*,video/*,audio/*,.dwg,.dxf,.skp,.glb," + documentAccept;

export async function removeAgentReference(ctx: Pick<CanvasNodeContext, "node" | "getNode" | "getConnections" | "transact">, sourceNodeId: string) {
    const targetNodeId = ctx.node.id;
    if (sourceNodeId === targetNodeId) return;
    const groupId = ctx.getNode(sourceNodeId)?.metadata?.groupId;
    const group = groupId && ctx.getNode(groupId)?.type === "group" ? groupId : undefined;
    const edges = ctx.getConnections().filter(edge => (edge.fromNodeId === sourceNodeId || edge.fromNodeId === group) && edge.toNodeId === targetNodeId);
    const ops: CanvasDocumentOp[] = [{ type: "delete_connections", ids: edges.map(edge => edge.id) }];
    for (const edge of edges) {
        if (edge.fromNodeId === group) ops.push({ type: "connect_nodes", connection: { ...edge, excludedNodeIds: [...new Set([...(edge.excludedNodeIds ?? []), sourceNodeId])] } });
    }
    if (edges.length) await ctx.transact(ops);
}

export type AgentAttachment = {
    id: string;
    // 回合存档会分配工具读取 ID，草稿引用仍绑定原上传项。
    mentionId?: string;
    bytes?: number;
    name: string;
    mimeType: string;
    storageKey?: string;
    url?: string;
    modelStorageKey?: string;
    source: "upload" | "upstream" | "current";
    nodeId?: string;
};

type AttachmentRecord = {
    attachments?: (Omit<AgentAttachment, "id" | "source"> & Partial<Pick<AgentAttachment, "id" | "source">>)[];
    images?: { name: string; storageKey: string }[];
};

const extensionMime: Record<string, string> = { ".dwg": "application/acad", ".dxf": "application/dxf", ".skp": "application/octet-stream", ".glb": "model/gltf-binary" };

export function attachmentMimeType(name: string, mimeType?: string) {
    const extension = name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? "";
    return documentMime(name) ?? extensionMime[extension] ?? (mimeType || "application/octet-stream");
}

export function upstreamAttachments(nodes: readonly ReadonlyCanvasNode[]): AgentAttachment[] {
    return nodes.flatMap((node): AgentAttachment[] => {
        const { metadata } = node;
        if (!metadata) return [];
        const source = { source: "upstream" as const, nodeId: node.id };
        const id = `upstream:${node.id}`;
        if (node.type === "autocad:drawing" || node.type === "sketchup:model") {
            const files: AgentAttachment[] = [];
            const original = nativeOriginal(node);
            if (original) files.push({ ...source, id, ...original, mimeType: attachmentMimeType(original.name) });
            const dxf = nativeSourceDxf(node);
            if (dxf) files.push({ ...source, id: `${id}:dxf`, ...dxf, mimeType: "application/dxf" });
            if (metadata.mediaKind === "image" && metadata.storageKey) {
                files.push({ ...source, id: `${id}:media`, name: `${node.title}.png`, storageKey: metadata.storageKey, mimeType: "image/png" });
            }
            return files;
        }
        const model = metadata.sketchupView as { slot?: string; name?: string } | undefined;
        const original = node.type === "sketchup-viewer:model" ? model
            : node.type === "cadcraft:drawing" ? { slot: metadata.cadSlot, name: metadata.cadName } : undefined;
        const file = metadata.attachments?.find(item => item.slot === original?.slot);
        if (file) {
            const name = typeof original?.name === "string" ? original.name : node.title;
            return [{ ...source, id, name, storageKey: file.storageKey, mimeType: attachmentMimeType(name) }];
        }

        const attachments = (metadata.attachments ?? []).map(({ slot, storageKey }): AgentAttachment => {
            const name = /\.[^./\\]+$/.test(slot) ? slot : node.title;
            return { ...source, id: `${id}:file:${slot}`, name, storageKey, mimeType: attachmentMimeType(name), ...(documentMime(name) && metadata.bytes !== undefined && { bytes: metadata.bytes }) };
        });
        const kind = node.type === "image" || node.type === "video" || node.type === "audio" ? node.type : metadata.mediaKind ?? (metadata.mimeType?.startsWith("image/") ? "image" : undefined);
        if (!kind) return attachments;

        const primary = kind === "image"
            ? metadata.images?.find(item => item.id === (metadata.primaryImageId ?? metadata.images?.[0]?.id))
            : metadata.mediaResults?.find(item => item.id === (metadata.primaryMediaId ?? metadata.mediaResults?.[0]?.id));
        const { storageKey, content, mimeType } = primary ?? metadata;
        if (!storageKey && !content) return attachments;
        return [{
            ...source, id: `${id}:media`, name: node.title,
            ...(storageKey ? { storageKey } : { url: content }),
            mimeType: mimeType?.startsWith(`${kind}/`) ? mimeType : `${kind}/*`,
        }, ...attachments];
    });
}

export async function uploadAgentDocument(file: File, media: PluginContext["media"], signal: AbortSignal): Promise<AgentAttachment> {
    if (!media.saveDocument) throw Error("请更新画布以支持文档附件。");
    const doc = await media.saveDocument(file);
    signal.throwIfAborted();
    return { ...doc, mentionId: doc.id, source: "upload" };
}

export function attachmentDocuments(turns: readonly (AttachmentRecord & DocumentMessage)[], current: readonly AgentAttachment[]): AgentDocument[] {
    const docs = new Map<string, AgentDocument>();
    function add({ id, storageKey, name, bytes }: AgentAttachment | AgentDocument) {
        const mimeType = documentMime(name);
        if (mimeType && storageKey) docs.set(id, { id, name, storageKey, mimeType, bytes });
    }
    for (const turn of turns) {
        savedAttachments(turn).forEach(add);
        messageDocuments(turn).forEach(add);
    }
    current.forEach(add);
    return [...docs.values()];
}

export function attachmentDraftKey({ id, storageKey, url }: AgentAttachment) {
    return JSON.stringify([id, storageKey, url]);
}

export function isFileAttachment({ mimeType }: AgentAttachment) {
    return !/^(image|video|audio)\//.test(mimeType);
}

export function savedAttachments(turn: AttachmentRecord): AgentAttachment[] {
    if (turn.attachments?.length) return turn.attachments.map(attachment => ({
        ...attachment,
        id: attachment.id ?? `${attachment.source ?? "upload"}:${attachment.storageKey ?? attachment.url}`,
        source: attachment.source ?? "upload",
    }));
    return (turn.images ?? []).map(image => ({ id: `upload:${image.storageKey}`, name: image.name, mimeType: "image/*", storageKey: image.storageKey, modelStorageKey: image.storageKey, source: "upload" }));
}

type ImageSource = Pick<AgentAttachment, "source" | "storageKey" | "modelStorageKey" | "url">;

function imageReference({ source, modelStorageKey, storageKey, url }: ImageSource) {
    const key = source === "upload" ? modelStorageKey : storageKey;
    return key ? { storageKey: key } : url ? { url } : undefined;
}

export function attachmentImageReferences(attachments: readonly AgentAttachment[]): NonNullable<RunTextAgentInput["references"]> {
    return attachments.flatMap(attachment => {
        const reference = attachment.mimeType.startsWith("image/") && imageReference(attachment);
        return reference ? [reference] : [];
    });
}

export async function readAttachmentImage(attachment: ImageSource,
    images: Pick<PluginContext["images"], "preview" | "read">, readFile: PluginContext["files"]["read"], signal: AbortSignal) {
    signal.throwIfAborted();
    const reference = imageReference(attachment);
    if (reference?.storageKey) {
        const preview = await images.preview(reference.storageKey, signal).catch(() => null);
        signal.throwIfAborted();
        if (preview?.size) return preview;
    }
    if (reference) {
        const image = await images.read(reference.storageKey, reference.url, signal).catch(() => null);
        signal.throwIfAborted();
        if (image?.size) return image;
    }
    if (attachment.source !== "upload" || !attachment.storageKey) return null;
    const original = await readFile(attachment.storageKey);
    signal.throwIfAborted();
    return original?.size ? original : null;
}

export function historicalFileAttachments(turns: readonly AttachmentRecord[], current: readonly AgentAttachment[]) {
    const files = new Map<string, AgentAttachment>();
    for (const turn of turns) {
        for (const attachment of savedAttachments(turn)) {
            if (!attachment.mimeType.startsWith("image/")) files.set(attachment.id, attachment);
        }
    }
    for (const attachment of current) files.delete(attachment.id);
    return [...files.values()];
}

export function resolveAttachment(reference: string, attachments: readonly AgentAttachment[]) {
    const byId = attachments.find(attachment => attachment.id === reference);
    if (byId) return byId;
    const byName = attachments.filter(attachment => attachment.name === reference);
    if (byName.length === 1) return byName[0];
    if (byName.length > 1) throw new Error(`会话中有多个名为 ${reference} 的附件，请使用附件 ID。`);
    throw new Error(`当前对话中找不到附件 ${reference}，请确认它已发送或重新添加。`);
}

export function formatAttachmentContext(label: string, attachments: readonly AgentAttachment[]) {
    if (!attachments.length) return "";
    const metadata = attachments.map(({ id, name, mimeType, source, nodeId }) => ({ attachmentId: id, name, mimeType, source, nodeId }));
    return `\n${label}：${JSON.stringify(metadata)}`;
}
