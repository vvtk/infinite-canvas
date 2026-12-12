import { nanoid } from "nanoid";
import type { CanvasNodeResource } from "@infinite-canvas/plugin-sdk";
import { CanvasNodeType, type CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import { STANDARD_NODE_SIZE } from "@infinite-canvas/shared/canvas/schema/node-specs";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { uploadMediaFile } from "@workbench/services/file-storage";
import { pluginRegistry } from "@workbench/lib/plugins/registry";
import { imageMetadata, videoMetadata } from "./canvas-node-factory";
import { prepareImage } from "./canvas-session-media";
import type { CanvasSession } from "./canvas-session";
import { hostContext } from "./host-actions";
import { readNodeResource } from "./node-registry";
import { requireVideoFrameSource } from "./canvas-video-frame";

/** 先接收全部素材，再一次写图；保存失败的重试只 flush，不重复创建节点。 */
export async function saveVideoToolFiles(session: CanvasSession, nodeId: string, expected: CanvasNodeResource, files: File[], signal: AbortSignal, committed: (ids: string[]) => void) {
    const controller = new AbortController();
    const lifetime = AbortSignal.any([signal, session.signal, expected.signal, controller.signal]);
    const context = hostContext(session, lifetime);
    const source = () => {
        lifetime.throwIfAborted();
        const node = session.getSnapshot().nodes.find(item => item.id === nodeId);
        if (!node) throw new PluginError("PLUGIN_NOT_FOUND");
        requireVideoFrameSource(readNodeResource(node, "execute", context.scope), expected);
        return node;
    };
    const check = () => {
        try { source(); } catch (error) { controller.abort(error); }
    };
    const unsubscribe = session.subscribe(check);
    const unsubscribeRegistry = pluginRegistry.subscribeAll(check);
    try {
        source();
        const prepared = [];
        for (const file of files) {
            source();
            const image = file.type.startsWith("image/");
            const metadata = image ? imageMetadata(await prepareImage(file, lifetime)) : videoMetadata(await uploadMediaFile(file, "media", lifetime));
            prepared.push({ type: image ? CanvasNodeType.Image : CanvasNodeType.Video, title: file.name.replace(/\.[^.]+$/, ""), metadata });
        }
        const node = source();
        const graph = session.getSnapshot();
        const children: CanvasNodeData[] = [];
        const x = node.position.x + node.width + 96;
        let y = node.position.y;
        for (const output of prepared) {
            while ([...graph.nodes, ...children].some(item => item.id !== node.id && item.position.x < x + STANDARD_NODE_SIZE.width && item.position.x + item.width > x && item.position.y < y + STANDARD_NODE_SIZE.height && item.position.y + item.height > y)) y += STANDARD_NODE_SIZE.height + 24;
            children.push({ ...output, id: nanoid(), ...STANDARD_NODE_SIZE, position: { x, y }, metadata: { ...output.metadata, keepMediaFrame: true } });
            y += STANDARD_NODE_SIZE.height + 24;
        }
        source();
        session.transact(children.flatMap(child => [
            { type: "add_node" as const, node: child },
            { type: "connect_nodes" as const, connection: { id: nanoid(), fromNodeId: node.id, toNodeId: child.id } },
        ]), { source: { kind: "ui" } });
        committed(children.map(child => child.id));
        await session.flush();
    } finally {
        unsubscribe();
        unsubscribeRegistry();
    }
}
