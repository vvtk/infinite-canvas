import type { CanvasAssetInput } from "@infinite-canvas/plugin-sdk";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { toCanvasAssetInput } from "@workbench/lib/asset-utils";
import { readImageBlob } from "@workbench/services/image-storage";
import { readMediaBlob, uploadMediaFile } from "@workbench/services/file-storage";
import { flushAssetWrites, useAssetStore } from "@workbench/stores/use-asset-store";
import { prepareImage } from "./canvas-session-media";

export const CANVAS_ASSET_DRAG_TYPE = "application/x-infinite-canvas-asset";
export type CanvasAssetDrag = { source: "mine" | "public"; id: string };
type PublicAssetReader = (id: string, signal: AbortSignal) => Promise<CanvasAssetInput>;
let readPublicAsset: PublicAssetReader | undefined;

/** 云库接入读取接口，卸载时解绑；公共存储键永远不写入私人画布。 */
export function registerPublicCanvasAssetReader(reader: PublicAssetReader) {
    readPublicAsset = reader;
    return () => { if (readPublicAsset === reader) readPublicAsset = undefined; };
}

export function parseCanvasAssetDrag(data: string): CanvasAssetDrag | null {
    try {
        const value = JSON.parse(data);
        return value && (value.source === "mine" || value.source === "public") && typeof value.id === "string" && value.id.trim()
            ? { source: value.source, id: value.id } : null;
    } catch { return null; }
}

export function writeCanvasAssetDrag(transfer: DataTransfer, asset: CanvasAssetDrag) {
    transfer.setData(CANVAS_ASSET_DRAG_TYPE, JSON.stringify(asset));
    transfer.effectAllowed = "copy";
}

/** 公共素材先下载成独立原件并等待私人资产保存回执，再允许入图。 */
export async function resolveCanvasAssetDrag(drag: CanvasAssetDrag, signal: AbortSignal): Promise<CanvasAssetInput> {
    signal.throwIfAborted();
    if (!useAssetStore.getState().hydrated) throw new PluginError("PLUGIN_INACTIVE");
    if (drag.source === "mine") {
        const asset = useAssetStore.getState().assets.find((item) => item.id === drag.id);
        if (!asset) throw new PluginError("PLUGIN_NOT_FOUND");
        return toCanvasAssetInput(asset);
    }
    const reader = readPublicAsset;
    if (!reader) throw new PluginError("PLUGIN_INACTIVE");
    const asset = await reader(drag.id, signal);
    signal.throwIfAborted();
    if (reader !== readPublicAsset) throw new PluginError("PLUGIN_INACTIVE");
    const common = { title: asset.title, coverUrl: "", source: "公共资产", metadata: { source: "public", publicAssetId: drag.id } };
    let id: string;
    if (asset.kind === "text") id = useAssetStore.getState().addAsset({ ...common, kind: "text", data: { content: asset.content } });
    else {
        if (!("url" in asset) || !asset.url) throw new PluginError("PLUGIN_NOT_FOUND");
        const blob = asset.kind === "image" ? await readImageBlob(undefined, asset.url, { signal }) : await readMediaBlob(undefined, asset.url, { signal });
        const media = asset.kind === "image" ? await prepareImage(blob, signal) : await uploadMediaFile(blob, asset.kind, signal);
        signal.throwIfAborted();
        if (reader !== readPublicAsset) throw new PluginError("PLUGIN_INACTIVE");
        const data = { storageKey: media.storageKey, width: media.width || 0, height: media.height || 0, bytes: media.bytes, mimeType: media.mimeType };
        id = useAssetStore.getState().addAsset(asset.kind === "image" ? { ...common, kind: "image", data } : { ...common, kind: asset.kind, data });
    }
    await flushAssetWrites();
    signal.throwIfAborted();
    if (reader !== readPublicAsset) throw new PluginError("PLUGIN_INACTIVE");
    const saved = useAssetStore.getState().assets.find((item) => item.id === id);
    if (!saved) throw new PluginError("PLUGIN_NOT_FOUND");
    return toCanvasAssetInput(saved);
}
