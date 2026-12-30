import { documentMime, type AgentAttachment, type PluginContext } from "@infinite-canvas/plugin-sdk";

export function snapshotAttachments(turnId: string, attachments: readonly AgentAttachment[]) {
    return attachments.map((attachment, index) => ({ ...attachment, id: documentMime(attachment.name) ? attachment.id : `${turnId}:${index + 1}` }));
}

export function readCadAttachments(attachments: readonly AgentAttachment[], readMedia: PluginContext["media"]["read"]) {
    const byId = new Map(attachments.map(attachment => [attachment.id, attachment]));
    return async (id: string, format: "dxf" | "glb", signal: AbortSignal) => {
        signal.throwIfAborted();
        const attachment = byId.get(id);
        if (!attachment) throw new Error(`当前对话找不到附件 ${id}，请确认文件已发送。`);
        const expectedMime = format === "dxf" ? "application/dxf" : "model/gltf-binary";
        if (attachment.mimeType !== expectedMime || !attachment.storageKey && !attachment.url) {
            throw new Error(`附件「${attachment.name}」不是可读取的 ${format.toUpperCase()} 文件。`);
        }
        try {
            const blob = await readMedia(attachment.storageKey, attachment.url, signal);
            const bytes = await blob.arrayBuffer();
            signal.throwIfAborted();
            return { name: attachment.name, bytes };
        } catch (error) {
            signal.throwIfAborted();
            const reason = error instanceof Error ? error.message : String(error);
            throw new Error(`无法读取附件「${attachment.name}」：${reason}`);
        }
    };
}
