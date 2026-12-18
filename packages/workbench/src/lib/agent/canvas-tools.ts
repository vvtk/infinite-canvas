import { liveCanvas } from "@workbench/lib/canvas/live-sessions";
import { executeCanvasAgentOps } from "@workbench/lib/canvas/canvas-agent-ops";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import type { AgentCanvasContext } from "@workbench/stores/use-agent-store";
import { nanoid } from "nanoid";
import { tool, zodSchema, type ToolSet } from "ai";
import { useAgentStore } from "@workbench/stores/use-agent-store";
import { buildCanvasToolRequest } from "@infinite-canvas/shared/canvas/tools/operations";
import { compactCanvasState, readCanvasNodes, summarizeCanvasChanges, parseToolInput } from "@infinite-canvas/shared/canvas/tools/tools";
import { toolDescriptions, toolInputSchemas, toolNames, type ToolName } from "@infinite-canvas/shared/canvas/tools/schemas";
import { canvasToolError } from "@infinite-canvas/shared/canvas/tools/errors";
import type { CanvasAgentOp } from "@infinite-canvas/shared/canvas/tools/types";
import { z } from "zod";
import type { CanvasDelivery } from "@workbench/services/agent/artifacts";
import { agentAssetTool, isSiteTool, readViewImage, runSiteTool } from "./agent-site-tools";
import { listNodeDefinitions } from "@workbench/lib/canvas/node-registry";
import { cadTool, sketchupTool } from "./professional-agents";
import { discoverAgentTools } from "./plugin-tools";
import { canvasBinding, pluginProjectBinding } from "@workbench/lib/plugins/runtime";
import { runPluginInstallTool } from "./plugin-install-tools";

const insertMedia = toolInputSchemas.canvas_insert_media.extend({ artifactId: z.string().min(1).optional() });

export async function executeCanvasTool(name: ToolName, input: unknown, projectId: string, signal?: AbortSignal, retained?: AgentCanvasContext, delivery?: CanvasDelivery) {
    signal?.throwIfAborted();
    const context = retained ?? useAgentStore.getState().canvasContext;
    context?.signal.throwIfAborted();
    if (context?.snapshot.projectId !== projectId) throw new Error("CANVAS_CHANGED");
    const args = (delivery && name === "canvas_insert_media" ? insertMedia.parse(input) : parseToolInput(name, input)) as Record<string, unknown>;
    const { snapshot } = context;
    if (name === "canvas_list_plugins" || name === "canvas_install_plugin") {
        const active = signal ? AbortSignal.any([context.signal, signal]) : context.signal;
        const result = await runPluginInstallTool(name, args, active);
        active.throwIfAborted();
        if (!retained && useAgentStore.getState().canvasContext?.applyOps !== context.applyOps) throw new Error("CANVAS_CHANGED");
        return result;
    }
    if (name === "canvas_get_state") return {
        ...compactCanvasState(snapshot, args),
        pluginNodeTypes: listNodeDefinitions().filter(node => node.type.includes(":")).map(({ type, title }) => ({ type, title })),
    };
    if (name === "canvas_get_nodes") return readCanvasNodes(snapshot, (args as { ids: string[] }).ids);
    if (isSiteTool(name)) return runSiteTool(name, args, { canvasSnapshot: snapshot, signal, retained, delivery });
    const request = buildCanvasToolRequest(name, args, snapshot, nanoid);
    const ops = request.input.ops as CanvasAgentOp[];
    const next = await context.applyOps(ops);
    signal?.throwIfAborted();
    if (!retained && useAgentStore.getState().canvasContext?.applyOps !== context.applyOps) throw new Error("CANVAS_CHANGED");
    if (!retained) useAgentStore.getState().setCanvasContext({ ...context, snapshot: next });
    return summarizeCanvasChanges(snapshot, next, ops);
}

// 本轮共享等待集合，刷新工具不能让 SketchUp 使用尚未保存的旧 DXF。
export async function createCanvasTools(projectId: string, signal?: AbortSignal, waitingForCad = new Set<string>(), delivery?: CanvasDelivery): Promise<ToolSet> {
    const session = liveCanvas(projectId);
    const retained: AgentCanvasContext | undefined = session && {
        signal: session.signal,
        get snapshot() {
            const { nodes, connections, selection, viewport } = session.getSnapshot();
            const title = useCanvasStore.getState().openProject(projectId)!.title;
            return { projectId, title, nodes, connections, selectedNodeIds: selection.nodeIds, viewport };
        },
        applyOps(ops = []) { return executeCanvasAgentOps(session, this.snapshot.title, ops, signal); },
    };
    const builtins = Object.fromEntries(toolNames.map((name) => [name, name === "assets_add" ? agentAssetTool(() => {
        const context = retained ?? useAgentStore.getState().canvasContext;
        if (context?.snapshot.projectId !== projectId) return;
        return { canvasSnapshot: context.snapshot, delivery, signal: signal ? AbortSignal.any([context.signal, signal]) : context.signal };
    }, delivery?.get) : tool({
        description: toolDescriptions[name] + (delivery && name === "canvas_insert_media" ? "交付图片同时传原 artifactId 和 assetId，SketchUp 来源自动连线并返回 sourceNodeId。" : ""),
        inputSchema: zodSchema(delivery && name === "canvas_insert_media" ? insertMedia : toolInputSchemas[name]),
        ...(name === "canvas_view_image" && {
            toModelOutput: async ({ output }: { output: unknown }) => {
                const { ok, result } = output as { ok: boolean; result?: { storageKey: string } };
                if (!ok || !result) return { type: "json" as const, value: output as never };
                const image = await readViewImage(result.storageKey);
                return { type: "content" as const, value: [{ type: "file" as const, mediaType: image.mimeType, data: { type: "data" as const, data: image.data } }] };
            },
        }),
        execute: async (input, { abortSignal }) => {
            try {
                const active = signal && abortSignal ? AbortSignal.any([signal, abortSignal]) : signal ?? abortSignal;
                return { ok: true, result: await executeCanvasTool(name, input, projectId, active, retained, delivery) };
            } catch (error) {
                return { ok: false, error: canvasToolError(error) };
            }
        },
    })]));
    const plugins = await discoverAgentTools(session || pluginProjectBinding?.projectId === projectId ? projectId : undefined, signal, session && canvasBinding(session));
    return { ...builtins, ...Object.fromEntries(plugins.map(({ descriptor, inputSchema, execute }) => [descriptor.name, tool({
        description: descriptor.description, inputSchema: zodSchema(inputSchema),
        execute: async (input, { abortSignal, toolCallId }) => {
            const { name } = descriptor;
            const nodeId = (input as { nodeId: string }).nodeId;
            if (name === cadTool) waitingForCad.add(nodeId);
            try {
                const active = signal && abortSignal ? AbortSignal.any([signal, abortSignal]) : signal ?? abortSignal;
                active?.throwIfAborted();
                if (name === sketchupTool && (retained ?? useAgentStore.getState().canvasContext)?.snapshot.connections.some(edge =>
                    edge.toNodeId === nodeId && waitingForCad.has(edge.fromNodeId))) {
                    return { ok: false, error: { message: "上游 CAD 本轮未保存 DXF，请先完成交付。" } };
                }
                const result = await execute(input, active, toolCallId);
                const status = (result as { status?: string } | null)?.status;
                if (name === cadTool && status === "saved") waitingForCad.delete(nodeId);
                const failed = (name === cadTool || name === sketchupTool) && (status === "failed" || status === "save_failed");
                return { ok: !failed, result };
            } catch (error) { return { ok: false, error: canvasToolError(error) }; }
        },
    })])) };
}
