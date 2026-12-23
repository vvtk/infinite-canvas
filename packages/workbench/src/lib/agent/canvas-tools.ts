import { liveCanvas } from "@workbench/lib/canvas/live-sessions";
import { getCanvasReferenceNodes } from "@infinite-canvas/shared/canvas/reference-nodes";
import { executeCanvasAgentOps, prepareCanvasAgentOps } from "@workbench/lib/canvas/canvas-agent-ops";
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
import { delegateNodeType, nativeSketchupTool } from "./professional-agents";
import { discoverAgentTools } from "./plugin-tools";
import { canvasBinding, pluginProjectBinding } from "@workbench/lib/plugins/runtime";
import { runPluginInstallTool } from "./plugin-install-tools";

const insertMedia = toolInputSchemas.canvas_insert_media.extend({ artifactId: z.string().min(1).optional() });

function requireSaved(snapshot: AgentCanvasContext["snapshot"], nodeId: string, waiting: Set<string>) {
    const { nodes, connections } = snapshot;
    const sources = new Set(connections.filter(edge => edge.toNodeId === nodeId).map(edge => edge.fromNodeId));
    const upstream = getCanvasReferenceNodes(nodes.filter(node => sources.has(node.id)), nodes, nodeId, connections);
    if (upstream.some(node => waiting.has(node.id))) throw new Error("UPSTREAM_NOT_SAVED");
}

export async function executeCanvasTool(name: ToolName, input: unknown, projectId: string, signal?: AbortSignal, retained?: AgentCanvasContext, delivery?: CanvasDelivery, waiting?: Set<string>) {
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
    if (waiting?.size) {
        // 按整批操作后的连线和组成员判定，拒绝时不写入半条流程。
        const prepared = prepareCanvasAgentOps(snapshot, ops);
        for (const op of prepared.documentOps) {
            if (op.type === "connect_nodes") requireSaved(prepared.snapshot, op.connection.toNodeId, waiting);
        }
        for (const op of prepared.generations) requireSaved(prepared.snapshot, op.nodeId, waiting);
    }
    const next = await context.applyOps(ops);
    signal?.throwIfAborted();
    if (!retained && useAgentStore.getState().canvasContext?.applyOps !== context.applyOps) throw new Error("CANVAS_CHANGED");
    if (!retained) useAgentStore.getState().setCanvasContext({ ...context, snapshot: next });
    return summarizeCanvasChanges(snapshot, next, ops);
}

// 同节点允许排队，较早的 saved 不能放行仍在等待的下一次修改。
const latestDelegation = new WeakMap<Set<string>, Map<string, symbol>>();

// 本轮共享等待集合，刷新工具不能让下游使用未交付的旧资源。
export async function createCanvasTools(projectId: string, signal?: AbortSignal, waitingForCad = new Set<string>(), delivery?: CanvasDelivery): Promise<ToolSet> {
    const latest = latestDelegation.get(waitingForCad) ?? new Map<string, symbol>();
    latestDelegation.set(waitingForCad, latest);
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
                return { ok: true, result: await executeCanvasTool(name, input, projectId, active, retained, delivery, waitingForCad) };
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
            const expectedType = delegateNodeType(name);
            const delegate = expectedType ? Symbol() : undefined;
            try {
                const active = signal && abortSignal ? AbortSignal.any([signal, abortSignal]) : signal ?? abortSignal;
                active?.throwIfAborted();
                if (delegate) {
                    const snapshot = (retained ?? useAgentStore.getState().canvasContext)?.snapshot;
                    if (snapshot?.nodes.some(node => node.id === nodeId && node.type === expectedType)) {
                        if (waitingForCad.size) requireSaved(snapshot, nodeId, waitingForCad);
                        latest.set(nodeId, delegate);
                        waitingForCad.add(nodeId);
                    }
                }
                const result = await execute(input, active, toolCallId);
                const status = (result as { status?: string } | null)?.status;
                if (delegate && status === "saved" && latest.get(nodeId) === delegate) {
                    waitingForCad.delete(nodeId);
                    latest.delete(nodeId);
                }
                const failed = delegate && (status === "failed" || status === "save_failed");
                return { ok: !failed, result, ...(name === nativeSketchupTool && status === "failed" && { stopDelegation: true }) };
            } catch (error) {
                return { ok: false, error: canvasToolError(error), ...(name === nativeSketchupTool && { stopDelegation: true }) };
            }
        },
    })])) };
}
