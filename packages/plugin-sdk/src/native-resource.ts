import type { NodeResourceContribution } from "./types";
import { nativeNodeTypes, nativeOriginal } from "@infinite-canvas/shared/canvas/schema/canvas";
export { nativeNodeTypes, nativeOriginal };

export function nativeResource(type: typeof nativeNodeTypes[keyof typeof nativeNodeTypes]): NodeResourceContribution {
    return { resolve(node, slotId) {
        const meta = node.metadata;
        if (node.type !== type || slotId !== undefined || meta?.mediaKind !== "image" || !meta.storageKey) return null;
        const attachment = nativeOriginal(node);
        return { kind: "image", storageKey: meta.storageKey, ...(attachment && { attachment }) };
    } };
}
