import type { InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import type { Asset } from "@/stores/use-asset-store";

export const CANVAS_ASSET_DRAG_TYPE = "application/x-infinite-canvas-asset";
export type CanvasAssetDrag = { source: "mine" | "public"; id: string };

export function parseCanvasAssetDrag(data: string): CanvasAssetDrag | null {
    try {
        const value: unknown = JSON.parse(data);
        if (!value || typeof value !== "object" || !("source" in value) || !("id" in value)) return null;
        const { source, id } = value;
        if ((source !== "mine" && source !== "public") || typeof id !== "string" || !id) return null;
        return { source, id };
    } catch {
        return null;
    }
}

export function buildAssetInsertPayload(asset: Asset): InsertAssetPayload {
    const { kind, title } = asset;
    if (kind === "text") return { kind, title, content: asset.data.content };
    if (kind === "image") return { kind, title, dataUrl: asset.data.dataUrl, storageKey: asset.data.storageKey };
    const { url, storageKey, width, height } = asset.data;
    return { kind, title, url, storageKey, width, height };
}
