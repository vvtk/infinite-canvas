import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { PluginError } from "@infinite-canvas/shared/plugins";
import type { CanvasImageGenerationSnapshot, CanvasNodeImage, CanvasWebImageWrite } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { CanvasSession } from "./canvas-session";
import { prepareImage } from "./canvas-session-media";
import { imageResultSlots, mergeImageResults } from "./node-media-results";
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
    if (!current || slotId && !current.metadata?.images?.some((image) => image.id === slotId) || write && !pendingWebImageWrite(current, write)) throw new PluginError("PLUGIN_NOT_FOUND");
    const slots = imageResultSlots(current, urls.length, slotId, taskId).map((slot) => ({ ...slot, generation: target.generation ?? slot.generation }));
    const writes = slots.map((slot, index) => index === 0 && write
        ? { ...write, slotId: slot.id }
        : reserveWebImageWrite(session, nodeId, retry ? "retry" : "generate", slot.id));
    session.updateDocument((document) => ({ ...document, nodes: document.nodes.map((node) => {
        if (node.id !== nodeId) return node;
        const next = mergeImageResults(node, slots, slotId, retry);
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
                const failed = slots.filter((slot) => node.metadata?.images?.some((image) => image.id === slot.id && image.status === "loading"))
                    .map((slot): CanvasNodeImage => ({ ...slot, status: "error", errorDetails: signal.aborted ? "请求已取消" : "图片保存失败，请重试。" }));
                let next = mergeImageResults(node, failed, slots[0].id, retry);
                for (const entry of writes) if (entry) next = clearWebImageWrite(next, entry);
                return next;
            }) }), { source: { kind: "system", id: "generation" }, history: false });
        }
        throw error;
    }
    const images: CanvasNodeImage[] = saved.map((result, index) => {
        const slot = slots[index];
        if (result.status === "rejected") return { ...slot, status: "error", errorDetails: result.reason instanceof ModelExecutionError ? result.reason.message : "图片保存失败，请重试。" };
        const image = result.value;
        return { ...slot, status: "success", content: image.url ?? "", storageKey: image.storageKey,
            naturalWidth: image.width, naturalHeight: image.height, bytes: image.bytes, mimeType: image.mimeType };
    });
    const failed = saved.find((result) => result.status === "rejected");
    return { images, writes, error: failed?.reason };
}
