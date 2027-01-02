import { Film, Scissors, Video, ZoomIn } from "lucide-react";
import { nanoid } from "nanoid";
import type { CanvasNodeContext, NodeToolContribution, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { canvasApply, menus, nodeOpenPanel, nodeTools } from "@infinite-canvas/plugin-sdk/builtin";
import { CanvasNodeType } from "@infinite-canvas/shared/canvas/schema/canvas";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { builtinPlugin } from "@workbench/lib/plugins/registry";
import { getNodeDefinition, readNodeResource } from "@workbench/lib/canvas/node-registry";
import { createCanvasNode } from "@workbench/lib/canvas/canvas-node-factory";
import { VideoCaptureMenu } from "../video-capture-menu";
import { hostActions } from "@workbench/lib/canvas/host-actions";

const editorType = "video-edit:editor";

async function createTarget(ctx: CanvasNodeContext, type: string, inputs: readonly ReadonlyCanvasNode[], kind?: "trim" | "merge") {
    ctx.scope.signal.throwIfAborted();
    if (!getNodeDefinition(type)) throw new PluginError("PLUGIN_INACTIVE");
    const current = inputs.map((node) => ctx.getNode(node.id));
    if (current.some((node) => !node || node.type !== (kind ? CanvasNodeType.Video : CanvasNodeType.Image) || !readNodeResource(node, "render", ctx.scope))) throw new PluginError("PLUGIN_NOT_FOUND");
    const source = ctx.getNode(ctx.node.id);
    if (!source) throw new PluginError("PLUGIN_NOT_FOUND");
    const node = createCanvasNode(type, { x: source.position.x + source.width + 280, y: source.position.y + source.height / 2 }, kind ? { videoEditRecipe: { kind, ids: inputs.map((node) => node.id) } } : undefined);
    await ctx.commands.execute(canvasApply, { ops: [
        { type: "add_node", node },
        ...inputs.map((input) => ({ type: "connect_nodes" as const, connection: { id: nanoid(), fromNodeId: input.id, toNodeId: node.id } })),
    ], selection: { nodeIds: [node.id], connectionId: null } }, { scope: ctx.scope });
    await ctx.commands.execute(nodeOpenPanel, { nodeId: node.id }, { scope: ctx.scope });
}

/** 裁剪与截帧内置，顺序合并仍由剪辑插件提供。 */
export function registerBuiltinVideoShortcuts() {
    const tools: Array<[string, NodeToolContribution["resolve"]]> = [
        ["image-to-video", (ctx) => ctx.node.type === CanvasNodeType.Image && readNodeResource(ctx.node, "render", ctx.scope)?.kind === "image" ? { title: "用这张图片生成视频", label: "图生视频", icon: <Video className="size-4" />, defaultVisible: false, run: () => createTarget(ctx, CanvasNodeType.Video, [ctx.node]) } : null],
        ["video-trim", (ctx) => ctx.node.type === CanvasNodeType.Video && readNodeResource(ctx.node, "render", ctx.scope)?.kind === "video" ? { title: "裁剪视频", label: "裁剪", icon: <Scissors className="size-4" />, run: () => hostActions.nodeOpenVideoTool({ nodeId: ctx.node.id, mode: "trim" }) } : null],
        ["video-upscale", (ctx) => ctx.node.type === CanvasNodeType.Video && readNodeResource(ctx.node, "render", ctx.scope)?.kind === "video" ? { title: "放大与 AI 超分", label: "放大", icon: <ZoomIn className="size-4" />, run: () => hostActions.nodeOpenVideoTool({ nodeId: ctx.node.id, mode: "upscale" }) } : null],
        ["video-merge", (ctx) => {
            if (ctx.node.type !== CanvasNodeType.Video || !getNodeDefinition(editorType)) return null;
            const selected = new Set(ctx.getSnapshot().selection.nodeIds);
            const inputs = ctx.getNodes().filter((node) => selected.has(node.id) && node.type === CanvasNodeType.Video && readNodeResource(node, "render", ctx.scope)?.kind === "video");
            return inputs.length > 1 ? { title: "按画布节点顺序合并选中视频", label: "合并", icon: <Film className="size-4" />, run: () => createTarget(ctx, editorType, inputs, "merge") } : null;
        }],
    ];
    const dispose = tools.map(([id, resolve]) => builtinPlugin.extensions.contribute(nodeTools, { id: `builtin:${id}`, value: { resolve } }));
    dispose.push(builtinPlugin.extensions.contribute(menus, {
        id: "builtin:video-capture-menu",
        value: {
            id: "builtin:video-capture-menu",
            locations: ["canvas.nodeToolbar"],
            transform: ({ canvas, target, items }) => {
                if (target.location !== "canvas.nodeToolbar") return items;
                const node = canvas.getNodes().find(item => item.id === target.nodeId);
                if (node?.type !== CanvasNodeType.Video || readNodeResource(node, "render")?.kind !== "video") return items;
                return [{ id: "builtin:video-capture", type: "content", title: "截取帧", Content: VideoCaptureMenu }, ...items];
            },
        },
    }));
    return () => { for (const release of dispose) release(); };
}
