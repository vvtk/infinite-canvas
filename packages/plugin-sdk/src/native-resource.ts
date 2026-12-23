import type { NodeResourceContribution, ReadonlyCanvasNode } from "./types";
import { nativeNodeTypes, nativeOriginal } from "@infinite-canvas/shared/canvas/schema/canvas";
export { nativeNodeTypes, nativeOriginal };

export function nativeSourceDxf(node: ReadonlyCanvasNode) {
    const name = node.metadata?.autocadDxfSlot;
    if (node.type !== nativeNodeTypes.cad || !name || !/^[^/\\]+\.dxf$/i.test(name)) return;
    const storageKey = node.metadata?.attachments?.find(item => item.slot === name)?.storageKey;
    if (storageKey) return { name, storageKey };
}

export function nativeResource(type: typeof nativeNodeTypes[keyof typeof nativeNodeTypes]): NodeResourceContribution {
    return { resolve(node, slotId) {
        const meta = node.metadata;
        if (node.type !== type || slotId !== undefined || meta?.mediaKind !== "image" || !meta.storageKey) return null;
        const attachment = nativeOriginal(node);
        return { kind: "image", storageKey: meta.storageKey, ...(attachment && { attachment }) };
    } };
}
