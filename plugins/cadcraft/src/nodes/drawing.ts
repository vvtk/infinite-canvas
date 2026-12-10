import type { CanvasNodeContext, NodeResourceContribution, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { canvasImportMedia } from "@infinite-canvas/plugin-sdk/builtin";
import { mime, type CadFile } from "../editor/protocol";
import type { CadRequest } from "../editor/bridge";

export const cadType = "cadcraft:drawing";

export function savedCad(node?: ReadonlyCanvasNode | null) {
    if (node?.type !== cadType) return null;
    const name = node.metadata?.cadName;
    const file = node.metadata?.attachments?.find(item => item.slot === node.metadata?.cadSlot);
    return typeof name === "string" && file ? { name, storageKey: file.storageKey } : null;
}

export const cadResource: NodeResourceContribution = {
    resolve(node, slotId) {
        if (slotId !== undefined) return null;
        const attachment = savedCad(node);
        const storageKey = node.metadata?.storageKey;
        return attachment && storageKey && node.metadata?.mediaKind === "image" ? { kind: "image", storageKey, attachment } : null;
    },
};

type StorageContext = Pick<CanvasNodeContext, "images" | "media" | "updateMetadata">;

export async function captureDrawing(ctx: Pick<CanvasNodeContext, "commands" | "node" | "scope">, request: CadRequest, name: string, signal: AbortSignal,
    checkCurrent: (signal: AbortSignal) => void = active => active.throwIfAborted()) {
    checkCurrent(signal);
    const image = await request<{ bytes: ArrayBuffer; width: number; height: number }>({ type: "capture-view" }, signal);
    checkCurrent(signal);
    const filename = `${name.replace(/\.(dxf|png)$/i, "")} · 截图.png`;
    const file = new File([image.bytes], filename, { type: mime.png });
    await ctx.commands.execute(canvasImportMedia, { sourceNodeId: ctx.node.id, files: [file] }, { scope: ctx.scope, signal });
    return { name: filename, width: image.width, height: image.height, status: "截图已添加到画布并连线" };
}

export async function readDrawing(ctx: Pick<StorageContext, "media">, node: ReadonlyCanvasNode, signal: AbortSignal): Promise<CadFile | null> {
    const saved = savedCad(node);
    if (!saved) return null;
    const blob = await ctx.media.read(saved.storageKey, undefined, signal);
    const bytes = await blob.arrayBuffer();
    signal.throwIfAborted();
    return { name: saved.name, bytes };
}

export async function saveDrawing(ctx: StorageContext, request: CadRequest, file: CadFile, signal: AbortSignal) {
    const image = await request<{ bytes: ArrayBuffer }>({ type: "thumbnail" }, signal);
    const thumbnail = await ctx.images.store(new Blob([image.bytes], { type: mime.png }), signal, { thumbnail: true });
    URL.revokeObjectURL(thumbnail.url);
    signal.throwIfAborted();
    if (!thumbnail.storageKey) throw new Error("图纸缩略图未保存，请重试");
    // 新槽位上传新文件，旧槽位仍供画布撤销使用。
    const slot = `drawing-${crypto.randomUUID()}`;
    await ctx.updateMetadata({ cadSlot: slot, cadName: file.name, mediaKind: "image", storageKey: thumbnail.storageKey, mimeType: thumbnail.mimeType }, {
        signal, keys: [slot], files: [{ key: slot, file: new Blob([file.bytes], { type: mime.dxf }) }],
    });
}
