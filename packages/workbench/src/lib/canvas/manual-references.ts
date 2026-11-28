import { nanoid } from "nanoid";
import type { CommandContext } from "@infinite-canvas/plugin-sdk";
import { CanvasNodeType, type CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { prepareImage } from "./canvas-session-media";
import { audioMetadata, getCanvasNodeCreationSpec, imageMetadata, videoMetadata } from "./canvas-node-factory";
import { fitNodeSize } from "./canvas-node-size";
import { commitHostTransaction } from "./host-transaction";
import { uploadMediaFile } from "@workbench/services/file-storage";

/** 原件先持久化，再用一个事务写入参考节点及连线；项目切换或目标删除时不写入。 */
export async function uploadCanvasReferences(nodeId: string, files: readonly File[], context: CommandContext) {
    const canvas = context.canvas!;
    const target = canvas.getNodes().find((node) => node.id === nodeId);
    if (!target) throw new PluginError("PLUGIN_NOT_FOUND");
    const nodes: CanvasNodeData[] = [];
    const { width, height, metadata: imageDefaults } = getCanvasNodeCreationSpec(CanvasNodeType.Image);
    let y = target.position.y;
    for (const file of files) {
        context.signal.throwIfAborted();
        const kind = file.type.startsWith("image/") ? CanvasNodeType.Image : file.type.startsWith("video/") ? CanvasNodeType.Video : file.type.startsWith("audio/") ? CanvasNodeType.Audio : undefined;
        if (!kind) continue;
        const metadata = kind === CanvasNodeType.Image ? { ...imageDefaults, ...imageMetadata(await prepareImage(file, context.signal)) }
            : kind === CanvasNodeType.Video ? videoMetadata(await uploadMediaFile(file, "video", context.signal))
                : audioMetadata(await uploadMediaFile(file, "audio", context.signal));
        const size = kind === CanvasNodeType.Image ? { width, height }
            : kind === CanvasNodeType.Audio ? { width: 320, height: 96 }
                : fitNodeSize(metadata.naturalWidth || 320, metadata.naturalHeight || 240);
        nodes.push({ id: nanoid(), type: kind, title: file.name, ...size,
            position: { x: target.position.x - size.width - 96, y }, metadata });
        y += size.height + 24;
    }
    context.signal.throwIfAborted();
    if (!canvas.getNodes().some((node) => node.id === nodeId && node.type === target.type)) throw new PluginError("PLUGIN_NOT_FOUND");
    return nodes.length ? commitHostTransaction(canvas, [
        ...nodes.map((node) => ({ type: "add_node" as const, node })),
        ...nodes.map((node) => ({ type: "connect_nodes" as const, connection: { id: nanoid(), fromNodeId: node.id, toNodeId: nodeId, uploadedReference: true } })),
    ]) : canvas.getSnapshot();
}
