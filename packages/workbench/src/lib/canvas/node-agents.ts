import type { CanvasGraph } from "@infinite-canvas/shared/canvas/schema/canvas";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { getSessionSignal } from "@workbench/features/llmroam/session-context";
import { useThreads } from "@workbench/services/create/agent-logs";
import { nodeQueueBusy, nodeRemoved, queueBusy, setNodeRemoved } from "@workbench/stores/use-agent-queue";
import { agentRun, canvasRuns, createKey } from "@workbench/stores/use-agent-runs";

// 委派等待面板就绪、原生任务等待执行票据时，可能尚未创建 AgentRun。
const tasks = new Set<{ canvasId: string; nodeId: string; account: AbortSignal }>();
export function holdNodeTask(canvasId: string, nodeId: string) {
    if (nodeRemoved(canvasId, nodeId)) throw new PluginError("PLUGIN_NOT_FOUND");
    const task = { canvasId, nodeId, account: getSessionSignal() };
    tasks.add(task);
    return () => tasks.delete(task);
}

function nativeKeys(canvasId: string, ids: Set<string>) {
    return useThreads.getState().threads.flatMap(thread => {
        const origin = thread.cad?.origin ?? thread.sketchup?.origin;
        return origin?.canvasId === canvasId && ids.has(origin.nodeId) ? [createKey(thread.id)] : [];
    });
}

export class NodeAgents {
    constructor(private canvasId: string) {}

    beforeChange(before: CanvasGraph, after: CanvasGraph, operation: "delete" | "undo" | "redo", deleted?: readonly string[]) {
        if (before.nodes === after.nodes) return;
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
        setNodeRemoved(id, removed, true);
        setNodeRemoved(id, restored, false);
    }
}
