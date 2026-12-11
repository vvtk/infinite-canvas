import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { PluginError } from "@infinite-canvas/shared/plugins";
import type { CanvasImageFile, CanvasImageGenerationSnapshot, CanvasWebImageWrite } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { CanvasSession } from "./canvas-session";
import { prepareImage } from "./canvas-session-media";
import { imageRequestResult, imageResultSlots, mergeImageResults } from "./node-media-results";
import { clearWebImageWrite, pendingWebImageWrite, reserveWebImageWrite } from "./web-image-writes";

export type CanvasImageResultTarget = {
    nodeId: string; slotId?: string; taskId?: string; signal: AbortSignal; write?: CanvasWebImageWrite; retry?: boolean; generation?: CanvasImageGenerationSnapshot;
};

/** 先登记整批结果与保存回执，再写图片；中途刷新可逐张恢复已经保存的内容。 */
export async function prepareCanvasImageResults(session: CanvasSession, target: CanvasImageResultTarget, urls: string[]) {
    const { nodeId, slotId, taskId, signal, write, retry } = target;
    signal.throwIfAborted();
    session.signal.throwIfAborted();
    if (!urls.length) throw new ModelExecutionError("MODEL_RESULT_MISSING");
    const current = session.getSnapshot().nodes.find((node) => node.id === nodeId);
    if (current?.metadata?.layerSplitSource && urls.length < 2) throw new ModelExecutionError("MODEL_RESULT_MISSING", "模型未返回多个图层，请选择支持图层拆分的图像模型。");
    if (!current || slotId && !current.metadata?.images?.some((image) => image.id === slotId) || write && !pendingWebImageWrite(current, write)) throw new PluginError("PLUGIN_NOT_FOUND");
    const slots = imageResultSlots(current, urls.length, slotId, taskId);
    const slot = { ...slots[0], generation: target.generation ?? slots[0].generation };
    const files: CanvasImageFile[] = slots.map(({ generation: _generation, pack: _pack, ...file }) => ({ ...file,
        content: "", storageKey: undefined, naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" }));
    const writes = files.map((file, index) => {
        const entry = index === 0 && write ? write : reserveWebImageWrite(session, nodeId, retry ? "retry" : "generate", slot.id);
        return entry && { ...entry, slotId: slot.id, memberId: files.length > 1 ? file.id : undefined };
    });
    session.updateDocument((document) => ({ ...document, nodes: document.nodes.map((node) => {
        if (node.id !== nodeId) return node;
        const next = mergeImageResults(node, [imageRequestResult(files, slot)], slot.id, retry);
        return { ...next, metadata: { ...next.metadata,
            webImageWrites: writes.some(Boolean) ? [...node.metadata?.webImageWrites?.filter((entry) => entry.storageKey !== write?.storageKey) ?? [], ...writes.filter((entry) => entry !== undefined)] : node.metadata?.webImageWrites,
        } };
    }) }), { source: { kind: "system", id: "generation" }, history: false });
    let saved: PromiseSettledResult<Awaited<ReturnType<typeof prepareImage>>>[];
    try {
        if (writes.some(Boolean)) await session.flush();
        signal.throwIfAborted();
        saved = await Promise.allSettled(urls.map((url, index) => prepareImage(url, signal, writes[index]?.storageKey)));
        signal.throwIfAborted();
    } catch (error) {
        if (!session.signal.aborted && (!signal.aborted || !taskId)) {
            session.updateDocument((document) => ({ ...document, nodes: document.nodes.map((node) => {
                if (node.id !== nodeId || write && !pendingWebImageWrite(node, write)) return node;
                if (!node.metadata?.images?.some((image) => image.id === slot.id && image.status === "loading")) return node;
                const failed = files.map((file): CanvasImageFile => ({ ...file, status: "error", errorDetails: signal.aborted ? "请求已取消" : "图片保存失败，请重试。" }));
                let next = mergeImageResults(node, [imageRequestResult(failed, slot)], slot.id, retry);
                for (const entry of writes) if (entry) next = clearWebImageWrite(next, entry);
                return next;
            }) }), { source: { kind: "system", id: "generation" }, history: false });
        }
        throw error;
    }
    const images: CanvasImageFile[] = saved.map((result, index) => {
        const slot = files[index];
        if (result.status === "rejected") return { ...slot, status: "error", errorDetails: result.reason instanceof ModelExecutionError ? result.reason.message : "图片保存失败，请重试。" };
        const image = result.value;
        return { ...slot, status: "success", content: image.url ?? "", storageKey: image.storageKey,
            naturalWidth: image.width, naturalHeight: image.height, bytes: image.bytes, mimeType: image.mimeType };
    });
    const failed = saved.find((result) => result.status === "rejected");
    return { images: [imageRequestResult(images, slot)], writes, error: failed?.reason };
}
