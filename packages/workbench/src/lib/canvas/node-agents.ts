import { toast } from "sonner";
import { storage } from "@workbench/services/storage/runtime";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import type { CanvasDocument, CanvasGraph } from "@infinite-canvas/shared/canvas/schema/canvas";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { getSession, getSessionSignal } from "@workbench/features/llmroam/session-context";
import { readAgentThreads, useThreads } from "@workbench/services/create/agent-logs";
import { clearRemovedNodeQueues, releaseNodeHistory, nodeQueueBusy, nodeRemoved, queueBusy, setNodeRemoved } from "@workbench/stores/use-agent-queue";
import { agentRun, canvasRuns, createKey } from "@workbench/stores/use-agent-runs";

// 委派等待面板就绪、原生任务等待执行票据时，可能尚未创建 AgentRun。
const pausedNative = new Map<string, Set<string>>();
export function nativeNodePaused(canvasId: string, nodeId: string) { return pausedNative.get(canvasId)?.has(nodeId) ?? false; }
export function assertNativeCanvasIdle(canvasId: string) {
    const threads = useThreads.getState().threads.filter(thread => (thread.cad?.origin ?? thread.sketchup?.origin ?? thread.pendingOrigin)?.canvasId === canvasId);
    if (threads.some(thread => !!agentRun(createKey(thread.id)))) throw new PluginError("PLUGIN_CHAT_BUSY", { cause: "delete" });
}
export async function pauseNativeCanvas(canvasId: string) {
    const loaded = await readAgentThreads(getSessionSignal());
    const current = useThreads.getState().threads;
    const known = new Set(current.map(thread => thread.id));
    const added = loaded.filter(thread => !known.has(thread.id));
    if (added.length) useThreads.setState({ threads: [...current, ...added] });
    const ids = new Set([...current, ...added].flatMap(thread => {
        const origin = thread.cad?.origin ?? thread.sketchup?.origin ?? thread.pendingOrigin;
        return origin?.canvasId === canvasId ? [origin.nodeId] : [];
    }));
    if (ids.size) pausedNative.set(canvasId, ids);
}
function setNativePaused(canvasId: string, ids: Set<string>, paused: boolean) {
    const current = pausedNative.get(canvasId) ?? new Set<string>();
    for (const id of ids) paused ? current.add(id) : current.delete(id);
    if (current.size) pausedNative.set(canvasId, current); else pausedNative.delete(canvasId);
}
const tasks = new Set<{ canvasId: string; nodeId: string; account: AbortSignal }>();
export function holdNodeTask(canvasId: string, nodeId: string) {
    if (nodeRemoved(canvasId, nodeId)) throw new PluginError("PLUGIN_NOT_FOUND");
    const task = { canvasId, nodeId, account: getSessionSignal() };
    tasks.add(task);
    return () => tasks.delete(task);
}

function nativeKeys(canvasId: string, ids: Set<string>) {
    return useThreads.getState().threads.flatMap(thread => {
        const origin = thread.cad?.origin ?? thread.sketchup?.origin ?? thread.pendingOrigin;
        return origin?.canvasId === canvasId && ids.has(origin.nodeId) ? [createKey(thread.id)] : [];
    });
}

// 关闭、快速重开和整图删除也必须排在同一条写入链上。
const writes = new Map<string, Promise<void>>();
const preferences = () => storage.workspacePreferences ?? storage.state;
const markerKey = (id: string) => `agent-removed-nodes:${JSON.stringify([getSession().userId, id])}`;
function serial(key: string, action: () => Promise<void>) {
    const result = (writes.get(key) ?? Promise.resolve()).then(action);
    const tail = result.catch(() => {}).finally(() => { if (writes.get(key) === tail) writes.delete(key); });
    writes.set(key, tail);
    return result;
}
export const nodeTasksBusy = () => tasks.size || writes.size;
export function waitNodeWrites(id: string) { return writes.get(markerKey(id)); }
export function deleteNodeMarkers(id: string) {
    const key = markerKey(id), signal = getSessionSignal();
    return serial(key, async () => {
        signal.throwIfAborted();
        await preferences().removeItem(key);
    });
}

export class NodeAgents {
    readonly signal = getSessionSignal();
    private key: string;
    private pending = new Map<string, string>();
    private ready = false;
    private version = 0;
    constructor(private canvasId: string) { this.key = markerKey(canvasId); }

    private warn() {
        if (!this.signal.aborted) toast.error("节点消息清理未完成，请重新打开画布重试。", { id: this.key });
    }
    private schedule(action: () => Promise<void>) {
        return serial(this.key, async () => {
            this.signal.throwIfAborted();
            await action();
        }).catch(() => this.warn());
    }
    private async persist() {
        this.signal.throwIfAborted();
        if (!this.ready) throw Error("节点标记读取失败");
        if (this.pending.size) await preferences().setItem(this.key, [...this.pending]);
        else await preferences().removeItem(this.key);
    }
    recover() {
        return this.schedule(async () => {
            const entries = await preferences().getItem<[string, string][]>(this.key) ?? [];
            this.signal.throwIfAborted();
            const loaded = await readAgentThreads(this.signal);
            const currentThreads = useThreads.getState().threads;
            const known = new Set(currentThreads.map(thread => thread.id));
            const added = loaded.filter(thread => !known.has(thread.id));
            if (added.length) useThreads.setState({ threads: [...currentThreads, ...added] });
            if (!Array.isArray(entries) || entries.some(row => !Array.isArray(row) || row.length !== 2 || row.some(v => typeof v !== "string"))) throw Error();
            this.pending = new Map(entries);
            this.ready = true;
            if (!entries.length) return;
            // 即使随后读取画布失败，也不能让新建节点复用待核对的 ID。
            const visible = useCanvasStore.getState().openProject(this.canvasId);
            if (!visible) throw Error();
            const existing = new Set(visible.nodes.map(n => n.id));
            setNodeRemoved(this.canvasId, new Set(entries.map(([id]) => id).filter(id => !existing.has(id))), true);
            const saved = await storage.projects.getItem<CanvasDocument>(this.canvasId);
            this.signal.throwIfAborted();
            const current = useCanvasStore.getState().openProject(this.canvasId);
            if (!current || saved?.id !== this.canvasId) throw Error();
            const restored = new Set<string>(), missing = new Set<string>();
            for (const [id, type] of entries) {
                const node = current.nodes.find(n => n.id === id);
                const stored = saved.nodes.find(n => n.id === id);
                if (node?.type !== stored?.type || node && node.type !== type) throw Error();
                if (node) restored.add(id); else missing.add(id);
            }
            setNodeRemoved(this.canvasId, restored, false);
            setNativePaused(this.canvasId, missing, true);
            await this.settle(saved, []);
        });
    }
    private async settle(saved: CanvasGraph, history: CanvasGraph[]) {
        if (!this.ready) throw Error();
        const current = new Map(saved.nodes.map(n => [n.id, n.type]));
        const missing = new Set<string>();
        const restored = new Set<string>();
        for (const [id, type] of this.pending) {
            if (current.get(id) === type && !nodeRemoved(this.canvasId, id)) restored.add(id);
            else if (!current.has(id) && nodeRemoved(this.canvasId, id)) missing.add(id);
            else throw Error("未能确认节点归属");
        }
        for (const graph of history) for (const node of graph.nodes) missing.delete(node.id);
        if (!missing.size && !restored.size) return;
        for (const id of restored) this.pending.delete(id);
        if (missing.size) await clearRemovedNodeQueues(this.canvasId, missing);
        for (const id of missing) this.pending.delete(id);
        await this.persist();
    }
    saved(graph: CanvasGraph, history: { past: CanvasGraph[]; future: CanvasGraph[] }) {
        if (!this.pending.size) return;
        const version = this.version;
        void this.schedule(async () => {
            if (this.version === version) await this.settle(graph, [...history.past, ...history.future]);
        });
    }
    saveFailed() { if (this.pending.size) this.warn(); }
    close(flush: Promise<void>) {
        if (this.signal.aborted) return;
        releaseNodeHistory(this.canvasId);
        if (!this.pending.size || !useCanvasStore.getState().openProject(this.canvasId)) return;
        return this.schedule(async () => {
            await flush;
            this.signal.throwIfAborted();
            const saved = await storage.projects.getItem<CanvasDocument>(this.canvasId);
            this.signal.throwIfAborted();
            if (saved?.id !== this.canvasId || !useCanvasStore.getState().openProject(this.canvasId)) throw Error();
            await this.settle(saved, []);
        });
    }

    beforeChange(before: CanvasGraph, after: CanvasGraph, operation: "delete" | "undo" | "redo", deleted?: readonly string[]) {
        this.signal.throwIfAborted();
        if (before.nodes === after.nodes) return;
        if (!this.ready) {
            const previous = new Set(before.nodes.map(node => node.id));
            if (after.nodes.some(node => node.type.includes(":") && !previous.has(node.id))) throw new PluginError("PLUGIN_OPERATION_FAILED");
        }
        const next = new Map(after.nodes.map(n => [n.id, n.type]));
        const explicit = new Set(deleted);
        const removed = new Set<string>();
        for (const node of before.nodes) {
            // 仅插件节点拥有节点对话；内置分组、媒体等不占用队列身份。
            if (!node.type.includes(":")) continue;
            if (explicit.has(node.id) || next.get(node.id) !== node.type) removed.add(node.id);
        }
        const id = this.canvasId;
        if (removed.size && (canvasRuns(id).some(run => run.nodeId && removed.has(run.nodeId)) || nodeQueueBusy(id, removed) ||
            [...tasks].some(t => !t.account.aborted && t.canvasId === id && removed.has(t.nodeId)) ||
            nativeKeys(id, removed).some(key => agentRun(key) || queueBusy(key)))) {
            throw new PluginError("PLUGIN_CHAT_BUSY", { cause: operation });
        }
        const restored = new Set<string>();
        for (const node of after.nodes) {
            // 禁止在同一事务内删除再复用 ID；历史快照才有权恢复被保留的身份。
            if (removed.has(node.id)) throw new PluginError("PLUGIN_CONFLICT");
            if (!nodeRemoved(id, node.id)) continue;
            if (operation === "delete") throw new PluginError("PLUGIN_CONFLICT");
            restored.add(node.id);
        }
        this.version++;
        if (!removed.size && !restored.size) return;
        if (!this.ready) throw new PluginError("PLUGIN_OPERATION_FAILED");
        for (const node of before.nodes) if (removed.has(node.id)) this.pending.set(node.id, node.type);
        // 撤销后的原节点也要等恢复快照落盘才撤掉标记，避免崩溃时误判。
        void this.schedule(() => this.persist());
        setNodeRemoved(id, removed, true);
        setNodeRemoved(id, restored, false);
        setNativePaused(id, removed, true);
        setNativePaused(id, restored, false);
    }
}
