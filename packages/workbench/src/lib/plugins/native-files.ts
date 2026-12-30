import { holdNodeTask, nativeNodePaused } from "../canvas/node-agents";
import { readMediaBlob } from "@workbench/services/file-storage";
import { canvasNeighbors } from "../canvas/graph-index";
import { sketchupAction, useSketchupConnections } from "@workbench/services/create/sketchup";
import { toast } from "sonner";
import { createNodeAgentQueue, nativeNodeTypes, nativeOriginal, upstreamAttachments, getAgentReferenceNodes, formatAgentTextReferences, type CapabilityCallContext, type NodeAgentRun } from "@infinite-canvas/plugin-sdk";
import type { SketchupCapability, CadState } from "@infinite-canvas/plugin-sdk/builtin";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { LocalAgentError } from "@workbench/services/agent/local";
import { readAgentThreads, saveAgentThread, useThreads, type CreateAgentThread } from "@workbench/services/create/agent-logs";
import { createSessionId } from "@workbench/services/create/logs";
import { bindingFor } from "@workbench/stores/use-agent-engine";
import { choosePendingFile, connectNativeFile } from "@workbench/services/create/native-file";
import { refreshNativePreview, saveNativeNode } from "@workbench/services/create/native-node";
import { drawingAction, useCadConnections } from "@workbench/services/create/autocad";
import { agentRun, chatKey, createKey, openCreationThread, useAgentRuns } from "@workbench/stores/use-agent-runs";
import { assignProject, loadProjects, ownerOf } from "@workbench/stores/use-creative-project-store";
import type { CanvasSession } from "../canvas/canvas-session";

// Never trust a copied metadata field or the most recently active conversation.
function drawingThread(canvasId: string, nodeId: string, kind: "cad" | "sketchup") {
    let latest: CreateAgentThread | undefined;
    for (const thread of useThreads.getState().threads) {
        const origin = thread[kind]?.origin ?? (thread.pendingFile === kind ? thread.pendingOrigin : undefined);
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
        const added = rows.filter(t => (t.pendingOrigin?.canvasId === canvas.projectId || t.cad?.origin?.canvasId === canvas.projectId || t.sketchup?.origin?.canvasId === canvas.projectId) && !known.has(t.id));
        if (added.length) useThreads.setState({ threads: [...threads, ...added] });
    }).catch(error => { loading.delete(canvas); throw error; });
    loading.set(canvas, pending);
    return pending;
}

type Kind = keyof typeof nativeNodeTypes;
const queues = new WeakMap<CanvasSession, Map<string, ReturnType<typeof createNodeAgentQueue>>>();
function enqueue(canvas: CanvasSession, nodeId: string, signal: AbortSignal) {
    const entries = queues.get(canvas) ?? new Map<string, ReturnType<typeof createNodeAgentQueue>>();
    queues.set(canvas, entries);
    const queue = entries.get(nodeId) ?? createNodeAgentQueue();
    entries.set(nodeId, queue);
    const release = holdNodeTask(canvas.projectId, nodeId);
    const ticket = queue(signal);
    return { ...ticket, release() { ticket.release(); release(); } };
}

async function ensureThread(canvas: CanvasSession, nodeId: string, kind: Kind, signal: AbortSignal) {
    const canvasId = canvas.projectId;
    await Promise.all([canvas.flush(), loadDrawings(canvas), loadProjects()]);
    signal.throwIfAborted();
    if (!canvas.getSnapshot().nodes.some(n => n.id === nodeId && n.type === nativeNodeTypes[kind])) throw new PluginError("PLUGIN_NOT_FOUND");
    const existing = drawingThread(canvasId, nodeId, kind);
    if (existing) return existing;
    const id = createSessionId();
    const project = ownerOf(`canvas:${canvasId}`)?.id;
    const now = Date.now();
    const thread: CreateAgentThread = { id, title: kind === "cad" ? "AutoCAD" : "SketchUp", pendingFile: kind, pendingOrigin: { canvasId, nodeId },
        binding: bindingFor(), createdAt: now, updatedAt: now, messages: [], items: [] };
    if (project) await assignProject(`session:${id}`, project);
    try { signal.throwIfAborted(); await saveAgentThread(thread); }
    catch (error) { if (project) await assignProject(`session:${id}`); throw error; }
    useThreads.setState(s => ({ threads: [thread, ...s.threads] }));
    return thread;
}

export function nativeNodeRunner(canvas: CanvasSession, kind: Kind): NodeAgentRun {
    return async ({ nodeId, prompt, resume, source, existing }, signal, parent, report) => {
        const stopped = new AbortController();
        const active = AbortSignal.any([signal, canvas.signal, stopped.signal]);
        const ticket = enqueue(canvas, nodeId, active);
        const current = () => canvas.getSnapshot().nodes.find(n => n.id === nodeId && n.type === nativeNodeTypes[kind]);
        const release = canvas.subscribe(() => { if (!current()) stopped.abort(); });
        try {
            await ticket.wait();
            active.throwIfAborted();
            if (!current()) return { status: "failed", summary: "原画布节点已移除，待发送消息已暂停。" };
            if (nativeNodePaused(canvas.projectId, nodeId)) return { status: "paused", summary: "原画布节点已移除，待发送消息已暂停。" };
            await loadDrawings(canvas);
            const bound = drawingThread(canvas.projectId, nodeId, kind);
            const running = bound && agentRun(createKey(bound.id));
            if (running) {
                // 等待创作页释放同一个副本，取消委派不能停止原对话。
                active.throwIfAborted();
                await new Promise<void>(resolve => {
                    const stop = () => resolve();
                    active.addEventListener("abort", stop, { once: true });
                    void running.done.then(() => { active.removeEventListener("abort", stop); resolve(); });
                });
            }
            active.throwIfAborted();
            const node = current();
            if (!node) return { status: "failed", summary: "目标原生节点已移除。" };
            const approvalId = parent?.startsWith("delegate:") ? chatKey(canvas.projectId, parent.slice("delegate:".length)) : undefined;
            const threadToDeliver = drawingThread(canvas.projectId, nodeId, kind);
            const savedKey = kind === "cad" ? "cadSaved" : "sketchupSaved";
            const saved = threadToDeliver?.[savedKey];
            if (resume && threadToDeliver && saved?.pendingDelivery) {
                const connection = await connectNativeFile(threadToDeliver, active, undefined, undefined, !!approvalId && await agentRun(approvalId)?.permission === "full");
                try {
                    const warning = await saveNativeNode(kind, connection, active);
                    const latest = drawingThread(canvas.projectId, nodeId, kind);
                    if (latest?.id !== threadToDeliver.id || latest[savedKey]?.at !== saved.at) throw new LocalAgentError("工作副本已变更");
                    const next = { ...latest, [savedKey]: { ...saved, pendingDelivery: undefined } };
                    await saveAgentThread(next);
                    useThreads.setState(s => ({ threads: s.threads.map(t => t.id === next.id ? next : t) }));
                    if (!threadToDeliver.sketchupSaved?.pendingImage) return { status: "saved", fileName: connection.file.name, summary: warning || "已补交工程附件" };
                } catch {
                    active.throwIfAborted();
                    return { status: "save_failed", summary: "工程附件仍未交付，请检查存储状态。" };
                } finally { connection.lease.close(); }
            }
            const graph = canvas.getSnapshot();
            const upstream = getAgentReferenceNodes(canvasNeighbors(graph, nodeId, "upstream", "connection"), graph.nodes, nodeId, graph.connections);
            const missing = upstream.find(n => (n.type === nativeNodeTypes.cad || n.type === nativeNodeTypes.sketchup) && !nativeOriginal(n));
            if (missing) return { status: "failed", summary: `${missing.title} 节点尚未保存工程文件。` };
            const attachments = [...upstreamAttachments([node]).map(a => ({ ...a, source: "current" as const })), ...upstreamAttachments(upstream)];
            for (const file of attachments) {
                if (file.storageKey && !/^(image|audio|video)\//.test(file.mimeType)) {
                    const blob = await readMediaBlob(file.storageKey, undefined, { signal: active });
                    if (!blob.size) throw new LocalAgentError(`无法读取工程附件：${file.name}`);
                }
            }
            active.throwIfAborted();
            const thread = await ensureThread(canvas, nodeId, kind, active);
            if (!thread) return { status: "failed", summary: "未创建工作副本。" };
            const references = attachments.filter(a => a.mimeType.startsWith("image/")).map(a => ({
                id: crypto.randomUUID(), name: a.name, type: a.mimeType, storageKey: a.storageKey, url: a.url,
            }));
            const texts = upstream.flatMap(n => n.type === "text" && n.metadata?.content ? [{ id: n.id, title: n.title, text: n.metadata.content }] : []);
            const task = (resume ? "继续上次任务，先核实当前状态。不得重复已完成或结果不明的修改。\n" : "") + prompt + formatAgentTextReferences(texts);
            const { runCreateTurn } = await import("@workbench/pages/create/use-create-agent");
            active.throwIfAborted();
            const result = await runCreateTurn(thread.id, task, { logs: [], references }, { signal: active, approvalId, report, attachments, threadId: parent, resume, intent: { source, existing } });
            active.throwIfAborted();
            const updated = current();
            const original = updated && nativeOriginal(updated);
            if (result?.status === "saved" && (!original || original.name !== result.fileName || original.storageKey === nativeOriginal(node)?.storageKey)) {
                return { status: "save_failed", summary: "未确认节点工程附件，请检查工作副本。" };
            }
            return result ?? { status: "failed", summary: "原生会话正在运行，请稍后继续。" };
        } catch (error) {
            signal.throwIfAborted();
            return { status: "failed", summary: error instanceof LocalAgentError ? error.message : "原生节点任务未完成，请检查工作副本、连接和附件。" };
        } finally { release(); ticket.release(); }
    };
}

export function nativeFileMethods(resolve: (context: CapabilityCallContext) => CanvasSession, kind: "cad" | "sketchup"): SketchupCapability {
    const sketchup = kind === "sketchup";
    const plugin = sketchup ? "sketchup" : "autocad";
    const type = nativeNodeTypes[kind];
    const connections = sketchup ? useSketchupConnections : useCadConnections;
    const opening = new Set<string>();
    function bound(context: CapabilityCallContext, nodeId: string) {
        if (context.callerId !== plugin || !context.scope.projectId) throw new PluginError("PLUGIN_INACTIVE");
        const canvas = resolve(context);
        if (!canvas.getSnapshot().nodes.some(n => n.id === nodeId && n.type === type)) throw new PluginError("PLUGIN_NOT_FOUND");
        return canvas;
    }
    return {
        watch({ nodeId, update }, context) {
            const canvas = bound(context, nodeId);
            let closed = false, previous = "";
            const refresh = () => {
                if (closed) return;
                const thread = drawingThread(canvas.projectId, nodeId, kind);
                const connection = thread && connections.getState()[thread.id];
                const state: CadState = thread ? {
                    name: thread[kind]?.name, connected: connection === "已连接" || connection === "已恢复，继续执行",
                    status: typeof connection === "string" && connection !== "已连接" ? connection : useAgentRuns.getState().statuses[createKey(thread.id)],
                    saved: !!(sketchup ? thread.sketchupSaved : thread.cadSaved),
                } : {};
                const next = JSON.stringify(state);
                if (previous !== next) { previous = next; update(state); }
            };
            const off = [useThreads.subscribe(refresh), connections.subscribe(refresh), useAgentRuns.subscribe(refresh)];
            const close = () => {
                closed = true;
                context.signal.removeEventListener("abort", close);
                off.forEach(stop => stop());
            };
            context.signal.addEventListener("abort", close, { once: true });
            void loadDrawings(canvas).then(refresh).catch(() => { if (!closed) update({ status: "读取失败，请重新打开" }); });
            return close;
        },
        async action({ nodeId, action }, context) {
            const canvas = bound(context, nodeId);
            const ticket = enqueue(canvas, nodeId, context.signal);
            try {
                await ticket.wait();
                await loadDrawings(canvas);
                bound(context, nodeId);
                const thread = drawingThread(canvas.projectId, nodeId, kind);
                if (!thread?.[kind]) {
                    if (action === "reveal") throw new LocalAgentError("尚无可定位的工作副本。");
                    const pending = await ensureThread(canvas, nodeId, kind, context.signal);
                    if (pending.pendingFile) await choosePendingFile(pending, undefined, context.signal);
                    if (action === "reconnect") return;
                }
                const prepared = drawingThread(canvas.projectId, nodeId, kind);
                if (!prepared?.[kind]) throw new LocalAgentError("未能确认工作副本。");
                if (action === "refresh") {
                    const connection = await connectNativeFile(prepared, context.signal);
                    try {
                        const warning = await refreshNativePreview(kind, connection, context.signal);
                        if (warning) toast.error(warning);
                    } finally { connection.lease.close(); }
                } else {
                    await (sketchup ? sketchupAction : drawingAction)(prepared.id, prepared[kind]!.id, action === "reconnect" ? "resume" : "reveal", context.signal);
                }
            } catch (error) {
                if (!context.signal.aborted) toast.error(error instanceof LocalAgentError ? error.message : "工作副本操作失败，请检查连接");
            } finally { ticket.release(); }
        },
        async open({ nodeId, blank, activate }, context) {
            const canvas = bound(context, nodeId);
            const canvasId = canvas.projectId;
            const key = JSON.stringify([canvasId, nodeId]);
            if (opening.has(key)) return;
            opening.add(key);
            const ticket = enqueue(canvas, nodeId, context.signal);
            try {
                await ticket.wait();
                let thread = await ensureThread(canvas, nodeId, kind, context.signal);
                if (thread.pendingFile && (blank !== undefined || activate)) {
                    await choosePendingFile(thread, blank, context.signal);
                    thread = drawingThread(canvasId, nodeId, kind)!;
                }
                if (!thread || context.signal.aborted) return;
                bound(context, nodeId);
                if (sketchup && activate && thread.sketchup) {
                    await sketchupAction(thread.id, thread.sketchup.id, "resume", context.signal);
                } else openCreationThread(thread.id);
            } catch (error) {
                if (!context.signal.aborted) toast.error(error instanceof LocalAgentError ? error.message : "无法打开创作对话，请检查画布保存状态和项目归属");
            } finally { ticket.release(); opening.delete(key); }
        },
    };
}
