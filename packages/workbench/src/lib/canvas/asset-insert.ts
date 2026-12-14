import { commitHostTransaction } from "@workbench/lib/canvas/host-transaction";
import { nanoid } from "nanoid";
import type { CanvasAssetInput, CanvasSnapshot, PluginCommand } from "@infinite-canvas/plugin-sdk";
import { canvasInsertAsset, commands, nodeOpenPanel } from "@infinite-canvas/plugin-sdk/builtin";
import { CanvasNodeType, type CanvasNodeData, type Position } from "@infinite-canvas/shared/canvas/schema/canvas";
import { NODE_DEFAULT_SIZE } from "@infinite-canvas/shared/canvas/schema/node-specs";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { executeCommand } from "@workbench/lib/plugins/commands";
import { builtinPlugin } from "@workbench/lib/plugins/registry";
import { readMediaBlob } from "@workbench/services/file-storage";
import { getNodeDefinition } from "./node-registry";
import { createCanvasNode, getCanvasNodeCreationSpec } from "./canvas-node-factory";
import type { CanvasSession } from "./canvas-session";

export function registerCanvasAssetInsert(session: CanvasSession) {
    const contribution: PluginCommand<{ asset: CanvasAssetInput; position: Position }, CanvasSnapshot> = {
        command: canvasInsertAsset,
        title: "插入素材",
        run: async ({ asset, position }, context) => {
            context.signal.throwIfAborted();
            if (session.signal.aborted || context.canvas?.projectId !== session.projectId) throw new PluginError("PLUGIN_PROJECT_CHANGED");
            const canvas = context.canvas;
            const signal = AbortSignal.any([context.signal, session.signal]);
            let node: CanvasNodeData;
            if (asset.kind === "text") {
                node = {
                    ...createCanvasNode(CanvasNodeType.Text, position, { content: asset.content, status: "success" }),
                    title: asset.title || asset.content.slice(0, 32) || "Assistant Text",
                };
            } else if (asset.kind === "cad" || asset.kind === "sketchup") {
                const type = asset.kind === "cad" ? "cadcraft:drawing" : "sketchup-viewer:model";
                if (!getNodeDefinition(type)) {
                    const { waitForPlugin } = await import("@workbench/lib/plugins/manager");
                    await waitForPlugin(asset.kind === "cad" ? "cadcraft" : "sketchup-viewer");
                    signal.throwIfAborted();
                }
                if (!getNodeDefinition(type)) throw new PluginError(asset.kind === "cad" ? "PLUGIN_CAD_REQUIRED" : "PLUGIN_SKETCHUP_REQUIRED");
                const slot = nanoid();
                const name = asset.title.toLowerCase().endsWith(`.${asset.format}`) ? asset.title : `${asset.title}.${asset.format}`;
                node = createCanvasNode(type, position, {
                    attachments: [{ slot, storageKey: asset.storageKey }],
                    ...(asset.coverKey && { mediaKind: "image", storageKey: asset.coverKey }),
                    ...(asset.kind === "cad" ? { cadName: name, cadSlot: slot } : { sketchupView: { slot, name, ...asset.view } }),
                    ...(asset.sha256 && { assetOriginHash: asset.sha256 }),
                });
                node.title = asset.title;
            } else if (asset.kind === "psd") {
                const { restorePsd } = await import("./psd-asset");
                const file = await readMediaBlob(asset.storageKey, undefined, { signal });
                const image = await restorePsd(file, signal).catch(cause => { throw new PluginError("PLUGIN_PSD_INVALID", { cause }); });
                const { storageKey, content, naturalWidth, naturalHeight, bytes, mimeType } = image;
                node = createCanvasNode(CanvasNodeType.Image, position, { storageKey, content, naturalWidth, naturalHeight, bytes, mimeType,
                    status: "success", primaryImageId: image.id, images: [image] });
                node.title = asset.title;
            } else {
                const imageSpec = asset.kind === "image" ? getCanvasNodeCreationSpec(CanvasNodeType.Image) : undefined;
                const size = imageSpec ?? NODE_DEFAULT_SIZE[asset.kind === "audio" ? CanvasNodeType.Audio : CanvasNodeType.Video];
                node = {
                    id: nanoid(),
                    type: asset.kind === "image" ? CanvasNodeType.Image : asset.kind === "audio" ? CanvasNodeType.Audio : CanvasNodeType.Video,
                    title: asset.kind === "image" ? asset.title.slice(0, 32) || "Generated Image" : asset.title,
                    position: { x: position.x - size.width / 2, y: position.y - size.height / 2 },
                    width: size.width,
                    height: size.height,
                    metadata: {
                        ...imageSpec?.metadata,
                        content: asset.url,
                        storageKey: asset.storageKey,
                        status: "success",
                        naturalWidth: asset.width,
                        naturalHeight: asset.height,
                        bytes: asset.bytes,
                        mimeType: asset.mimeType,
                        ...(asset.kind === "image" ? { prompt: asset.title } : {}),
                    },
                };
            }
            signal.throwIfAborted();
            commitHostTransaction(canvas, [{ type: "add_node", node }], { selection: { nodeIds: [node.id], connectionId: null } });
            await session.flush();
            signal.throwIfAborted();
            if (asset.kind === "image") await executeCommand(nodeOpenPanel, { nodeId: node.id }, { scope: context.scope, signal, session });
            signal.throwIfAborted();
            return canvas.getSnapshot();
        },
    };
    return builtinPlugin.extensions.contribute(commands, { id: canvasInsertAsset.id, value: contribution });
}
