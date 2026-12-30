import { nativeNodeTypes } from "@infinite-canvas/plugin-sdk";
import { applyOps, type CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import type { CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";
import { liveCanvas } from "@workbench/lib/canvas/live-sessions";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { imageBlobDimensions, saveImageBlob } from "../image-storage";
import { LocalAgentError } from "../agent/local";
import { connectNativeFile, nativeRetry } from "./native-file";

type Connection = Awaited<ReturnType<typeof connectNativeFile>>;
type Kind = keyof typeof nativeNodeTypes;

// 创作页可能没有挂载画布。始终按服务端核实的 origin 写回，不从当前选中项推断。
async function patchNode(kind: Kind, file: Connection["file"], metadata: CanvasNodeMetadata, signal: AbortSignal) {
    const { canvasId, nodeId } = file.origin!;
    const store = useCanvasStore.getState();
    await store.receiveProject(canvasId);
    signal.throwIfAborted();
    const session = liveCanvas(canvasId);
    const graph = session?.getSnapshot() ?? store.openProject(canvasId);
    if (!graph?.nodes.some(node => node.id === nodeId && node.type === nativeNodeTypes[kind])) throw new LocalAgentError("原画布节点已移除");
    const ops: CanvasDocumentOp[] = [{ type: "update_node", id: nodeId, metadata }];
    if (session) {
        session.transact(ops, { source: { kind: "system" } });
        await session.flush();
    } else {
        store.updateProject(canvasId, { nodes: applyOps(graph, ops).nodes });
        await store.flush(canvasId);
    }
}

// 工程附件和预览分别恢复；此处绝不重发 save 或建模操作。
function readOutput(connection: Connection, signal: AbortSignal, action: "snapshot" | "viewport" | "tool", args: object) {
    return nativeRetry(signal, async attempt => {
        if (attempt > 1) {
            connection.lease.close();
            const next = await connectNativeFile(connection.bound, signal, undefined, attempt, connection.allowInstall);
            connection.lease = next.lease;
            connection.screenshot = next.screenshot;
        }
        return connection.lease.request(action, { ...args, attempt });
    });
}

export async function refreshNativePreview(kind: Kind, connection: Connection, signal: AbortSignal, png?: string) {
    const { file } = connection;
    if (!file.origin) return;
    const unsupported = kind === "sketchup" && !connection.screenshot;
    try {
        if (!png && kind === "cad") png = (await readOutput(connection, signal, "viewport", { drawing: file.id })).value as string;
        if (!png && kind === "sketchup" && !unsupported) {
            const reply = await readOutput(connection, signal, "tool", { model: file.id, op: "get_viewport_screenshot", input: { view_preset: "current" } });
            png = (reply.value as { png_base64?: string })?.png_base64;
        }
        if (!png?.startsWith("iVBORw0KGgo")) throw Error("未取得视口");
        const blob = new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], { type: "image/png" });
        const size = await imageBlobDimensions(blob, signal);
        const storageKey = await saveImageBlob(blob);
        await patchNode(kind, file, { mediaKind: "image", storageKey, mimeType: "image/png", naturalWidth: size.width, naturalHeight: size.height, bytes: blob.size, nativePreviewError: undefined }, signal);
    } catch (error) {
        signal.throwIfAborted();
        const message = unsupported ? "当前版本不支持预览" : "预览生成失败，请刷新预览";
        await patchNode(kind, file, { nativePreviewError: message }, signal).catch(() => {});
        console.warn("[native-preview]", error);
        return message;
    }
}

export async function saveNativeNode(kind: Kind, connection: Connection, signal: AbortSignal) {
    const { file } = connection;
    if (!file.origin) return;
    const cad = kind === "cad";
    const snapshot = await readOutput(connection, signal, "snapshot", cad ? { drawing: file.id } : { model: file.id });
    const { storageKey } = snapshot;
    const dxf = cad && "dxf" in snapshot ? snapshot.dxf : undefined;
    if (!storageKey) throw new LocalAgentError("工作副本已保存，但未取得工程附件");
    const slot = `${kind}-${crypto.randomUUID()}`;
    const attachments = [{ slot, storageKey }];
    if (dxf) attachments.push({ slot: dxf.name, storageKey: dxf.storageKey });
    await patchNode(kind, file, {
        ...cad ? { autocadName: file.name, autocadSlot: slot, autocadDxfSlot: dxf?.name } : { sketchupName: file.name, sketchupSlot: slot },
        attachments, mediaKind: undefined, storageKey: undefined, mimeType: undefined,
        naturalWidth: undefined, naturalHeight: undefined, bytes: undefined, nativePreviewError: undefined,
    }, signal);
    return refreshNativePreview(kind, connection, signal);
}
