import type { CanvasNodeContext, NodeResourceContribution } from "@infinite-canvas/plugin-sdk";
import type { SavedView } from "../session";

export const sketchupType = "sketchup-viewer:model";

export function savedModel(node: CanvasNodeContext["node"] | undefined) {
    if (node?.type !== sketchupType) return null;
    const view = node.metadata?.sketchupView as SavedView | undefined;
    const attachment = node.metadata?.attachments?.find(item => item.slot === view?.slot);
    return view && attachment ? { name: view.name, storageKey: attachment.storageKey } : null;
}

export const sketchupResource: NodeResourceContribution = {
    resolve(node, slotId) {
        if (slotId !== undefined || node.metadata?.mediaKind !== "image" || !node.metadata.storageKey) return null;
        const attachment = savedModel(node);
        return attachment ? { kind: "image", storageKey: node.metadata.storageKey, attachment } : null;
    },
};
