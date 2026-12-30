import { documentMime, validateDocument } from "@infinite-canvas/shared/agent-document";
import { saveDocument } from "@workbench/services/agent/documents";
import { nanoid } from "nanoid";
import type { CommandContext } from "@infinite-canvas/plugin-sdk";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";
import { NODE_DEFAULT_SIZE } from "@infinite-canvas/shared/canvas/schema/node-specs";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { prepareImage } from "./canvas-session-media";
import { audioMetadata, getCanvasNodeCreationSpec, imageMetadata, videoMetadata } from "./canvas-node-factory";
import { fitNodeSize } from "./canvas-node-size";
import { commitHostTransaction } from "./host-transaction";
import { uploadMediaFile } from "@workbench/services/file-storage";
import { videoReferenceLimitMessage } from "./video-reference-limit";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";

/** 原件先持久化，再用一个事务写入参考节点及连线；项目切换或目标删除时不写入。 */
export async function uploadCanvasReferences(nodeId: string, files: readonly File[], context: CommandContext, allowModelFiles = false) {
    const canvas = context.canvas!;
    const target = canvas.getNodes().find((node) => node.id === nodeId);
    if (!target) throw new PluginError("PLUGIN_NOT_FOUND");
    const references = files.flatMap((file) => {
        let kind: CanvasNodeType;
        if (allowModelFiles && documentMime(file.name)) {
            validateDocument(file.name, file.size);
            kind = CanvasNodeType.File;
        } else if (allowModelFiles && /\.(dxf|skp|glb)$/i.test(file.name)) kind = CanvasNodeType.File;
        else if (file.type.startsWith("image/")) kind = CanvasNodeType.Image;
        else if (file.type.startsWith("video/")) kind = CanvasNodeType.Video;
        else if (file.type.startsWith("audio/")) kind = CanvasNodeType.Audio;
        else if (allowModelFiles) throw new Error(`不支持附件「${file.name}」。请选择 PDF、Office、CSV、图片、视频、音频、DXF、SKP 或 GLB 文件。`);
        else return [];
        return [{ file, kind }];
    });
    if (!references.length) return canvas.getSnapshot();
    const imageCount = references.filter(reference => reference.kind === CanvasNodeType.Image).length;
    const videoCount = references.filter(reference => reference.kind === CanvasNodeType.Video).length;
    const limitMessage = videoReferenceLimitMessage(canvas.getSnapshot(), nodeId, imageCount, context.scope, videoCount);
    if (limitMessage) { toast.warning(limitMessage, workbenchMessageOptions.warning); return canvas.getSnapshot(); }
    const nodes: Omit<CanvasNodeData, "position">[] = [];
    const { width, height, metadata: imageDefaults } = getCanvasNodeCreationSpec(CanvasNodeType.Image);
    for (const { file, kind } of references) {
        context.signal.throwIfAborted();
        let metadata: CanvasNodeMetadata;
        let size = { width, height };
        if (kind === CanvasNodeType.File) {
            const { storageKey } = documentMime(file.name) ? await saveDocument(file) : await uploadMediaFile(file, "file", context.signal);
            const { width, height } = NODE_DEFAULT_SIZE[CanvasNodeType.File];
            size = { width, height };
            metadata = { bytes: file.size, attachments: [{ slot: file.name, storageKey }], status: "success" };
        } else if (kind === CanvasNodeType.Image) {
            metadata = { ...imageDefaults, ...imageMetadata(await prepareImage(file, context.signal)) };
        } else if (kind === CanvasNodeType.Audio) {
            metadata = audioMetadata(await uploadMediaFile(file, "audio", context.signal));
            size = { width: 320, height: 96 };
        } else {
            metadata = videoMetadata(await uploadMediaFile(file, "video", context.signal));
            size = fitNodeSize(metadata.naturalWidth || 320, metadata.naturalHeight || 240);
        }
        nodes.push({ id: nanoid(), type: kind, title: file.name, ...size, metadata });
    }
    context.signal.throwIfAborted();
    const snapshot = canvas.getSnapshot();
    const current = snapshot.nodes.find(node => node.id === nodeId && node.type === target.type);
    if (!current) throw new PluginError("PLUGIN_NOT_FOUND");
    const currentLimitMessage = videoReferenceLimitMessage(snapshot, nodeId, imageCount, context.scope, videoCount);
    if (currentLimitMessage) { toast.warning(currentLimitMessage, workbenchMessageOptions.warning); return snapshot; }
    const existing = new Set(snapshot.connections.filter(edge => edge.toNodeId === nodeId && edge.uploadedReference).map(edge => edge.fromNodeId));
    let y = snapshot.nodes.reduce((bottom, node) => existing.has(node.id) && node.position.x < current.position.x
        ? Math.max(bottom, node.position.y + node.height + 24) : bottom, current.position.y);
    const result = commitHostTransaction(canvas, [
        ...nodes.map((node) => {
            const position = { x: current.position.x - node.width - 96, y };
            y += node.height + 24;
            return { type: "add_node" as const, node: { ...node, position } };
        }),
        ...nodes.map((node) => ({ type: "connect_nodes" as const, connection: { id: nanoid(), fromNodeId: node.id, toNodeId: nodeId, uploadedReference: true } })),
    ]);
    await canvas.flush();
    return result;
}
