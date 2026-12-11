import type { ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { layerEditorStateSchema } from "@infinite-canvas/shared/canvas/schema/canvas";
import { readImageBlob } from "@workbench/services/image-storage";
import { createZip } from "@workbench/lib/zip";
import { imageExtension } from "./canvas-generation-helpers";

type ImageResult = NonNullable<NonNullable<ReadonlyCanvasNode["metadata"]>["images"]>[number];
type ImagePack = NonNullable<ImageResult["pack"]>;
export const layerSplitPrompt = "Unstack this image. Put each visual element on its own transparent layer, positioned exactly where it appears in the original.";

/** 通过节点和结果槽位读取图片包；省略槽位时取主结果，包内保持模型返回顺序。 */
export function getImagePack(node: ReadonlyCanvasNode, slotId = node.metadata?.primaryImageId) {
    return (slotId ? node.metadata?.images?.find((image) => image.id === slotId) : node.metadata?.images?.[0])?.pack;
}

export function imagePackLayerCount(pack: ImagePack | undefined) {
    return pack?.editor?.layers.length ?? pack?.images.length ?? 0;
}

export async function createImagePackZip(pack: ImagePack, signal: AbortSignal, name = "图片包") {
    signal.throwIfAborted();
    if (pack.images.some((image) => image.status !== "success" || !(image.storageKey || image.content))) throw new PluginError("PLUGIN_IMAGE_PACK_INCOMPLETE");
    if (pack.editor && pack.editorFiles?.some(image => image.status !== "success" || !(image.storageKey || image.content))) throw new PluginError("PLUGIN_IMAGE_PACK_INCOMPLETE");
    try {
        if (pack.editor) {
            const { prepareLayerDocument, exportLayersZip } = await import("@workbench/components/canvas/layer-editor/document");
            const read = async (image: ImagePack["images"][number]) => ({ id: image.id, source: await readImageBlob(image.storageKey, image.content, { signal }) });
            const [files, editorFiles] = await Promise.all([Promise.all(pack.images.map(read)), Promise.all((pack.editorFiles ?? []).map(read))]);
            const state = layerEditorStateSchema.parse(pack.editor), svg = files.find(file => file.source.type === "image/svg+xml");
            const prepared = await prepareLayerDocument({ name, width: state.width, height: state.height, files, editorFiles, state, svg: svg ? await svg.source.text() : undefined }, signal);
            signal.throwIfAborted();
            const zip = await exportLayersZip(prepared.document, prepared.assets, name);
            signal.throwIfAborted();
            return zip;
        }
        const files = await Promise.all(pack.images.map(async (image, index) => {
            const blob = await readImageBlob(image.storageKey, image.content, { signal });
            if (!blob.size) throw new PluginError("PLUGIN_IMAGE_PACK_READ_FAILED");
            const extension = imageExtension(blob.type || image.mimeType);
            return { name: `${String(index + 1).padStart(3, "0")}.${extension === "jpeg" ? "jpg" : extension}`, data: blob };
        }));
        signal.throwIfAborted();
        const zip = await createZip(files);
        signal.throwIfAborted();
        return zip;
    } catch (error) {
        signal.throwIfAborted();
        throw new PluginError("PLUGIN_IMAGE_PACK_READ_FAILED", { cause: error });
    }
}
