import { toast } from "sonner";
import type { CapabilityCallContext } from "@infinite-canvas/plugin-sdk";
import type { AutoCadCapability, CadState } from "@infinite-canvas/plugin-sdk/builtin";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { LocalAgentError } from "@workbench/services/agent/local";
import { readAgentThreads, useThreads, type CreateAgentThread } from "@workbench/services/create/agent-logs";
import { createDrawing, useCadConnections } from "@workbench/services/create/autocad";
import { createKey, openCreationThread, useAgentRuns } from "@workbench/stores/use-agent-runs";
import { loadProjects, ownerOf } from "@workbench/stores/use-creative-project-store";
import type { CanvasSession } from "../canvas/canvas-session";

// Never trust a copied metadata field or the most recently active conversation.
export function drawingThread(canvasId: string, nodeId: string) {
    let latest: CreateAgentThread | undefined;
    for (const thread of useThreads.getState().threads) {
        const origin = thread.cad?.origin;
        if (origin?.canvasId === canvasId && origin.nodeId === nodeId && (!latest || latest.createdAt < thread.createdAt)) latest = thread;
    }
    return latest;
}

const loading = new WeakMap<CanvasSession, Promise<void>>();
function loadDrawings(canvas: CanvasSession) {
    const current = loading.get(canvas);
    if (current) return current;
    const pending = readAgentThreads(canvas.signal).then(rows => {
        const threads = useThreads.getState().threads;
        const known = new Set(threads.map(t => t.id));
        const added = rows.filter(t => t.cad?.origin?.canvasId === canvas.projectId && !known.has(t.id));
        if (added.length) useThreads.setState({ threads: [...threads, ...added] });
    }).catch(error => { loading.delete(canvas); throw error; });
    loading.set(canvas, pending);
    return pending;
}

export function autoCadMethods(resolve: (context: CapabilityCallContext) => CanvasSession): AutoCadCapability {
    const opening = new Set<string>();
    function bound(context: CapabilityCallContext, nodeId: string) {
        if (context.callerId !== "autocad" || !context.scope.projectId) throw new PluginError("PLUGIN_INACTIVE");
        const canvas = resolve(context);
        if (!canvas.getSnapshot().nodes.some(n => n.id === nodeId && n.type === "autocad:drawing")) throw new PluginError("PLUGIN_NOT_FOUND");
        return canvas;
    }
    return {
        watch({ nodeId, update }, context) {
            const canvas = bound(context, nodeId);
            let closed = false, previous = "";
            const refresh = () => {
                if (closed) return;
                const thread = drawingThread(canvas.projectId, nodeId);
                const state: CadState = thread ? {
                    name: thread.cad!.name, connected: !!useCadConnections.getState()[thread.id],
                    status: useAgentRuns.getState().statuses[createKey(thread.id)], saved: !!thread.cadSaved,
                } : {};
                const next = JSON.stringify(state);
                if (previous !== next) { previous = next; update(state); }
            };
            const off = [useThreads.subscribe(refresh), useCadConnections.subscribe(refresh), useAgentRuns.subscribe(refresh)];
            const close = () => {
                closed = true;
                context.signal.removeEventListener("abort", close);
                off.forEach(stop => stop());
            };
            context.signal.addEventListener("abort", close, { once: true });
            void loadDrawings(canvas).then(refresh).catch(() => { if (!closed) update({ status: "读取失败，请重新打开" }); });
            return close;
        },
        async open({ nodeId, blank }, context) {
            const canvas = bound(context, nodeId);
            const canvasId = canvas.projectId;
            const key = JSON.stringify([canvasId, nodeId]);
            if (opening.has(key)) return;
            opening.add(key);
            try {
                await Promise.all([canvas.flush(), loadDrawings(canvas), loadProjects()]);
                bound(context, nodeId);
                const existing = drawingThread(canvasId, nodeId);
                const id = existing?.id ?? await createDrawing(!!blank, ownerOf(`canvas:${canvasId}`)?.id, { canvasId, nodeId }, context.signal);
                if (!id || context.signal.aborted) return;
                bound(context, nodeId);
                openCreationThread(id);
            } catch (error) {
                if (!context.signal.aborted) toast.error(error instanceof LocalAgentError ? error.message : "无法打开 CAD 对话，请检查画布保存状态和项目归属");
            } finally { opening.delete(key); }
        },
    };
}
