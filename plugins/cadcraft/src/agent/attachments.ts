import type { AgentAttachment } from "@infinite-canvas/plugin-sdk";

export function snapshotAttachments(turnId: string, attachments: readonly AgentAttachment[]) {
    return attachments.map((attachment, index) => ({ ...attachment, id: `${turnId}:${index + 1}` }));
}
