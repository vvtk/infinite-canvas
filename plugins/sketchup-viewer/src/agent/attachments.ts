import type { PluginContext } from "@infinite-canvas/plugin-sdk";
import type { AgentAttachment, SketchupTurn } from "./history";

export function savedAttachments(turn: Pick<SketchupTurn, "attachments" | "images">): AgentAttachment[] {
    if (turn.attachments?.length) return turn.attachments.map(attachment => ({
        ...attachment,
        id: attachment.id ?? `${attachment.source ?? "upload"}:${attachment.storageKey}`,
        source: attachment.source ?? "upload",
    }));
    return (turn.images ?? []).map(image => ({ id: `upload:${image.storageKey}`, name: image.name, mimeType: "image/*", storageKey: image.storageKey, modelStorageKey: image.storageKey, source: "upload" }));
}

export async function readAttachmentImage({ storageKey, modelStorageKey }: Pick<AgentAttachment, "storageKey" | "modelStorageKey">,
    images: Pick<PluginContext["images"], "preview" | "read">, readFile: PluginContext["files"]["read"], signal: AbortSignal) {
    signal.throwIfAborted();
    if (modelStorageKey) {
        const preview = await images.preview(modelStorageKey, signal).catch(() => null);
        signal.throwIfAborted();
        if (preview?.size) return preview;
        const image = await images.read(modelStorageKey, undefined, signal).catch(() => null);
        signal.throwIfAborted();
        if (image?.size) return image;
    }
    const original = await readFile(storageKey);
    signal.throwIfAborted();
    return original?.size ? original : null;
}

export function historicalFileAttachments(turns: readonly SketchupTurn[], current: readonly AgentAttachment[]) {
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
    const metadata = attachments.map(({ id, name, mimeType, source }) => ({ attachmentId: id, name, mimeType, source }));
    return `\n${label}：${JSON.stringify(metadata)}`;
}
