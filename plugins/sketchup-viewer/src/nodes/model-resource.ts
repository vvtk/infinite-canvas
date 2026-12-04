import type { NodeResourceContribution } from "@infinite-canvas/plugin-sdk";
import type { SavedView } from "../session";

export const sketchupType = "sketchup-viewer:model";

export const sketchupResource: NodeResourceContribution = {
    resolve(node, slotId) {
        if (node.type !== sketchupType || slotId !== undefined || node.metadata?.mediaKind !== "image") return null;
        const view = node.metadata.sketchupView as SavedView | undefined;
        const attachment = node.metadata.attachments?.find(item => item.slot === view?.slot);
        if (!view || !attachment || !node.metadata.storageKey) return null;
        return { kind: "image", storageKey: node.metadata.storageKey, attachment: { name: view.name, storageKey: attachment.storageKey } };
    },
};
