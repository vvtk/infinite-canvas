import { readPsd, type Layer } from "ag-psd";
import { nanoid } from "nanoid";
import { toast } from "sonner";
import { PluginError } from "@infinite-canvas/shared/plugins";
import type { CanvasImageFile, CanvasLayerEditorState, CanvasNodeImage } from "@infinite-canvas/shared/canvas/schema/canvas";
import { canvasBlob } from "@workbench/components/canvas/layer-editor/document";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { saveImageBlob } from "@workbench/services/image-storage";

/** ag-psd 的 children 与编辑器一致，均由底向顶排列。 */
async function decode(file: Blob, signal: AbortSignal) {
    const bytes = await file.arrayBuffer();
    signal.throwIfAborted();
    const psd = readPsd(bytes, { skipThumbnail: true });
    const layers: Layer[] = [];
    let approximate = false;
    function collect(items: Layer[], hidden = false, opacity = 1) {
        for (const layer of items) {
            const invisible = hidden || !!layer.hidden;
            const alpha = opacity * (layer.opacity ?? 1);
            if (layer.mask || layer.realMask || layer.vectorMask || layer.placedLayer || layer.effects || layer.clipping || layer.adjustment ||
                (layer.blendMode && !["normal", "pass through"].includes(layer.blendMode))) approximate = true;
            if (layer.children) collect(layer.children, invisible, alpha);
            else if (layer.canvas) layers.push({ ...layer, hidden: invisible, opacity: alpha });
            else approximate = true;
        }
    }
    collect(psd.children ?? []);
    if (!layers.length && psd.canvas) layers.push({ name: "图层 1", canvas: psd.canvas });
    if (!layers.length) throw new PluginError("PLUGIN_PSD_INVALID");
    const { width, height } = psd;
    const composite = psd.canvas ?? document.createElement("canvas");
    if (!psd.canvas) {
        composite.width = width;
        composite.height = height;
        const ctx = composite.getContext("2d")!;
        for (const layer of layers) if (!layer.hidden) {
            ctx.globalAlpha = layer.opacity ?? 1;
            ctx.drawImage(layer.canvas!, layer.left ?? 0, layer.top ?? 0);
        }
    }
    return { width, height, composite, layers, approximate };
}

export async function psdCover(file: Blob, signal: AbortSignal) {
    const { width, height, composite } = await decode(file, signal);
    return { width, height, coverKey: await saveImageBlob(await canvasBlob(composite)) };
}

export async function restorePsd(file: Blob, signal: AbortSignal): Promise<CanvasNodeImage> {
    const { width, height, composite, layers, approximate } = await decode(file, signal);
    const save = async (canvas: HTMLCanvasElement): Promise<CanvasImageFile> => {
        signal.throwIfAborted();
        const blob = await canvasBlob(canvas);
        return { id: nanoid(), status: "success", storageKey: await saveImageBlob(blob), content: "", naturalWidth: canvas.width,
            naturalHeight: canvas.height, bytes: blob.size, mimeType: blob.type };
    };
    const images: CanvasImageFile[] = [];
    const editor: CanvasLayerEditorState = { width, height, layers: [] };
    for (const layer of layers) {
        const image = await save(layer.canvas!);
        images.push(image);
        const size = { width: image.naturalWidth, height: image.naturalHeight };
        editor.layers.push({ id: image.id, sourceId: image.id, name: layer.name ?? `图层 ${images.length}`, kind: "image",
            visible: !layer.hidden, locked: !!(layer.protected?.position || layer.protected?.all), x: layer.left ?? 0, y: layer.top ?? 0,
            ...size, scale: 1, opacity: layer.opacity ?? 1, crop: { x: 0, y: 0, ...size }, texts: [] });
    }
    const cover = await save(composite);
    if (approximate) toast.warning("部分蒙版、混合效果、智能对象或无像素的图层无法完整还原。已保留 PSD 原件。", workbenchMessageOptions.warning);
    return { ...cover, pack: { images, editor, original: structuredClone(editor) } };
}
