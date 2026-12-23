import type { NodeResourceContribution, ReadonlyCanvasNode } from "./types";

export const nativeNodeTypes = { cad: "autocad:drawing", sketchup: "sketchup:model" } as const;

export function nativeOriginal({ type, metadata }: ReadonlyCanvasNode) {
    const cad = type === nativeNodeTypes.cad;
    if (!metadata || !cad && type !== nativeNodeTypes.sketchup) return;
    const name = cad ? metadata.autocadName : metadata.sketchupName;
    const slot = cad ? metadata.autocadSlot : metadata.sketchupSlot;
    const file = metadata.attachments?.find(item => item.slot === slot);
    if (file?.storageKey && typeof name === "string" && (cad ? /\.(dwg|dxf)$/i : /\.skp$/i).test(name)) return { name, storageKey: file.storageKey };
}

export function nativeResource(type: typeof nativeNodeTypes[keyof typeof nativeNodeTypes]): NodeResourceContribution {
    return { resolve(node, slotId) {
        const meta = node.metadata;
        if (node.type !== type || slotId !== undefined || meta?.mediaKind !== "image" || !meta.storageKey) return null;
        const attachment = nativeOriginal(node);
        return { kind: "image", storageKey: meta.storageKey, ...(attachment && { attachment }) };
    } };
}
