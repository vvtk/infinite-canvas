import { create } from "zustand";
import { toast } from "sonner";
import type { AgentDispatchOutcome, AgentQueuedMessage, AgentQueueSelection, AgentQueueTarget } from "@infinite-canvas/shared/agent-runtime";
import { getSession, getSessionSignal, subscribe } from "@workbench/features/llmroam/session-context";
import { storage } from "@workbench/services/storage/runtime";

export type Queued = AgentQueuedMessage<{ text: string; [field: string]: unknown }>;
export class QueueBlocked extends Error {}
export type QueueSender = (message: Queued, saved: () => Promise<void>) => Promise<void>;
type Queue = { choice?: AgentQueueSelection; editChoice?: AgentQueueSelection; items: Queued[]; paused: boolean; expanded?: boolean; editing?: string; reason?: string };
export const useAgentQueues = create<Record<string, Queue | undefined>>(() => ({}));
export const branching = new Set<string>();
const queues = new Map<string, ReturnType<typeof createQueue>>();
const deleting = new Set<string>();
const removedNodes = new Map<string, Set<string>>();
const restoredNodes = new Map<string, Set<string>>();
const removedReason = "原画布节点已移除，待发送消息已暂停。";
const restoredReason = "节点已恢复，请核对待发送消息后继续。";
const records = () => storage.workspacePreferences ?? storage.state;
const prefix = "agent-queue:";
// runKey 的第一项是画布 ID，创作会话则用完整的 runKey 隔离。
function queueScope(key: string) {
    const [canvasId] = JSON.parse(key);
    return canvasId == null ? key : `canvas:${canvasId}`;
}
let account = getSession().key;
subscribe(() => {
    if (account === getSession().key) return;
    account = getSession().key;
    queues.clear(); branching.clear(); deleting.clear(); removedNodes.clear(); restoredNodes.clear();
    useAgentQueues.setState({}, true);
});
export function isQueueDeleting(key: string) {
    return deleting.has(queueScope(key));
}
export function nodeRemoved(canvasId: string, nodeId: string) {
    return removedNodes.get(canvasId)?.has(nodeId) ?? false;
}
export function setNodeRemoved(canvasId: string, ids: Set<string>, removed: boolean) {
    if (!ids.size) return;
    const blocked = removedNodes.get(canvasId) ?? new Set<string>();
    const restored = restoredNodes.get(canvasId) ?? new Set<string>();
    for (const id of ids) {
        if (removed) { blocked.add(id); restored.delete(id); }
        else { blocked.delete(id); restored.add(id); }
    }
    if (restored.size) restoredNodes.set(canvasId, restored);
    else restoredNodes.delete(canvasId);
    if (blocked.size) removedNodes.set(canvasId, blocked);
    else removedNodes.delete(canvasId);
    for (const [key, queue] of queues) {
        if (queue.scope === `canvas:${canvasId}` && ids.has(JSON.parse(key)[1])) queue.detach(removed ? removedReason : restoredReason);
    }
}
export const agentQueueBusy = () => branching.size || deleting.size || [...queues.values()].some(queue => queue.busy);
export function queueBusy(key: string) { return queues.get(key)?.busy ?? false; }
export function nodeQueueBusy(canvasId: string, ids: Set<string>) {
    for (const [key, queue] of queues) {
        if (queue.scope === `canvas:${canvasId}` && queue.busy && ids.has(JSON.parse(key)[1])) return true;
    }
    return false;
}
export function messageQueue(key: string) {
    let queue = queues.get(key);
    if (!queue) queues.set(key, queue = createQueue(key));
    return queue;
}
function evict(matches: (key: string) => boolean) {
    const state = { ...useAgentQueues.getState() };
    for (const key of queues.keys()) {
        if (!matches(key)) continue;
        queues.delete(key);
        delete state[key];
    }
    useAgentQueues.setState(state, true);
}

async function clearMatching(matches: (key: string) => boolean, singleKey?: string) {
    const owner = getSession(), signal = getSessionSignal();
    signal.throwIfAborted();
    if (singleKey) messageQueue(singleKey);
    else {
        // 未打开过的节点会话不会出现在画布助手历史或内存队列中。
        await records().iterate<unknown, void>((_, name) => {
            if (!name.startsWith(prefix) || signal.aborted) return;
            try {
                const [userId, key] = JSON.parse(name.slice(prefix.length));
                if (userId === owner.userId && matches(key)) messageQueue(key);
            } catch {
                // 非法键无法归属到当前画布，不能误删。
            }
        });
    }
    signal.throwIfAborted();
    const targets = [...queues].filter(([key]) => matches(key));
    await Promise.all(targets.map(([, queue]) => queue.load()));
    for (const [key, queue] of targets) {
        queue.assertIdle();
        for (const { target } of queue.state.items) {
            if (JSON.stringify([target.canvasId, target.nodeId, target.sessionId]) !== key) throw Error("无法确认消息归属。");
        }
    }
    for (const [, queue] of targets) await queue.clear();
    signal.throwIfAborted();
}

export async function clearRemovedNodeQueues(canvasId: string, ids: Set<string>) {
    const signal = getSessionSignal();
    const matches = (key: string) => {
        const [canvas, node] = JSON.parse(key);
        return canvas === canvasId && ids.has(node) && nodeRemoved(canvas, node);
    };
    await clearMatching(matches);
    signal.throwIfAborted();
    evict(matches);
    for (const id of ids) removedNodes.get(canvasId)?.delete(id);
    if (!removedNodes.get(canvasId)?.size) removedNodes.delete(canvasId);
}

export function releaseNodeHistory(canvasId: string) { restoredNodes.delete(canvasId); }

export async function withQueueDeletion(target: { key: string } | { canvasId: string }, remove: (clear: () => Promise<void>) => Promise<void>) {
    const owner = getSession(), signal = getSessionSignal();
    signal.throwIfAborted();
    const scope = "key" in target ? target.key : `canvas:${target.canvasId}`;
    const matches = (key: string) => queueScope(key) === scope;
    if (deleting.has(scope)) throw Error("正在删除，请稍后重试。");
    deleting.add(scope);
    try {
        await remove(() => clearMatching(matches, "key" in target ? target.key : undefined));
        signal.throwIfAborted();
        evict(matches);
        if ("canvasId" in target) {
            removedNodes.delete(target.canvasId);
            releaseNodeHistory(target.canvasId);
        }
    } catch (error) {
        if (!signal.aborted) {
            for (const queue of queues.values()) {
                if (queue.scope === scope && queue.state.items.length) queue.pause("删除未完成，请核对后继续。");
            }
        }
        throw error;
    } finally {
        if (owner.key === account) deleting.delete(scope);
    }
}
function createQueue(key: string) {
    const owner = getSession(), signal = getSessionSignal();
    const scope = queueScope(key);
    const [canvasId, nodeId] = JSON.parse(key);
    const blocked = () => nodeRemoved(canvasId, nodeId);
    const storageKey = prefix + JSON.stringify([owner.userId, key]);
    let sender: QueueSender | undefined;
    let generation = 0;
    let detached = nodeRemoved(canvasId, nodeId) ? removedReason : restoredNodes.get(canvasId)?.has(nodeId) ? restoredReason : undefined;
    let running = false, draining = false, waiting = false, loaded = false;
    let state: Queue = { items: [], paused: false };
    let writes = Promise.resolve();
    function check() {
        if (signal.aborted || owner.key !== getSession().key) throw Error("账号已切换，请重新打开对话。");
        if (queues.get(key) !== queue) throw Error("原对话已删除。");
    }
    function checkWritable() {
        check();
        if (deleting.has(scope)) throw Error("正在删除，无法发送消息。");
        if (blocked()) throw Error(removedReason);
    }
    function assertIdle() {
        check();
        if (queue.busy) throw Error("请先等待当前任务结束。");
    }
    function patch(change: Partial<Queue>) {
        check();
        state = { ...state, ...change };
        useAgentQueues.setState({ [key]: state });
    }
    function serialize(action: () => Promise<void>) {
        const result = writes.then(async () => {
            check();
            if (!loaded) {
                const items = await records().getItem<Queued[]>(storageKey) ?? [];
                if (items.length) patch({ paused: true, reason: detached ?? "已恢复未发送消息，请核对后继续。", items: items.map(item => item.state === "dispatching"
                    ? { ...item, state: "unconfirmed", error: "上次提交结果待核对，请查看聊天记录后移除，不会自动重发。" } : item) });
                loaded = true;
            }
            check();
            await action();
        });
        writes = result.catch(() => {});
        return result;
    }
    const load = (recorded?: (id: string) => boolean) => serialize(async () => {
        if (!recorded || !state.items.some(item => item.state === "unconfirmed" && recorded(item.id))) return;
        const items = state.items.filter(item => item.state !== "unconfirmed" || !recorded(item.id));
        if (items.length) await records().setItem(storageKey, items);
        else await records().removeItem(storageKey);
        patch({ items, paused: !!items.length, reason: items.length ? "已核对历史记录，请确认后继续。" : undefined });
    });
    const change = (fn: (items: Queued[]) => Queued[]) => serialize(async () => {
        const items = fn(state.items);
        if (items.length) await records().setItem(storageKey, items);
        else await records().removeItem(storageKey);
        patch({ items });
    });
    const pause = (reason?: string) => patch({ paused: true, reason });
    async function drain() {
        await writes;
        if (!state.items.length) sender = undefined;
        if (signal.aborted || deleting.has(scope) || blocked() || draining || running || waiting || state.paused || state.editing || !sender) return;
        const head = state.items[0];
        if (!head || head.state !== "queued") return;
        const send = sender;
        draining = true;
        let accepted = false;
        try {
            await change(items => {
                if (items[0] !== head || state.paused || state.editing) return items;
                return [{ ...head, state: "dispatching" }, ...items.slice(1)];
            });
            if (state.items[0]?.id !== head.id || state.items[0].state !== "dispatching") return;
            if (deleting.has(scope) || blocked() || state.paused || running || waiting || state.editing) {
                await change(items => [head, ...items.slice(1)]);
                return;
            }
            await send(head, async () => {
                check();
                accepted = true;
                await change(items => items.filter(m => m.id !== head.id)).catch(() => {
                    // 正式记录已落盘。即使删除队首失败，也不能让同一业务请求重新进入发送路径。
                    pause("待发送列表保存失败，请刷新核对聊天记录。");
                    patch({ items: state.items.map(m => m.id === head.id ? { ...m, state: "unconfirmed" } : m) });
                });
            });
            if (!accepted) throw Error("消息未确认提交，请核对会话和引用。");
        } catch (error) {
            if (signal.aborted) return;
            const reason = error instanceof Error ? error.message : "队列提交失败，请核对聊天记录。";
            pause(reason);
            await change(items => items.map(m => m.id !== head.id ? m : { ...m, state: accepted ? "unconfirmed" : error instanceof QueueBlocked ? "queued" : "needsAttention", error: reason }))
                .catch(() => pause("队列保存失败，请先核对聊天记录。"));
            toast.error(state.reason);
        } finally {
            draining = false;
            if (!signal.aborted && accepted && !state.paused) void drain();
        }
    }
    const queue = {
        scope, load, assertIdle,
        get busy(): boolean { return running || draining || state.items.some(item => item.state === "dispatching"); },
        get state() { return state; },
        detach(reason: string) {
            generation++;
            sender = undefined;
            detached = reason;
            patch({ paused: !!state.items.length, reason, editing: undefined, editChoice: undefined });
        },
        start() {
            checkWritable();
            running = true; waiting = false;
            if (loaded && !state.items.length && !draining) patch({ paused: false, reason: undefined, choice: undefined });
        },
        finish(outcome: AgentDispatchOutcome) {
            if (signal.aborted) return;
            running = false;
            waiting = outcome === "waiting";
            if (!waiting && outcome !== "completed") pause("上次任务未正常完成，请核对后继续。");
            if (!waiting && !state.items.length && state.choice) patch({ choice: undefined });
            if (!waiting) void drain();
        },
        async add(target: AgentQueueTarget, selection: AgentQueueSelection, draft: Queued["draft"], send: QueueSender) {
            checkWritable();
            const version = generation;
            const now = Date.now();
            const item: Queued = structuredClone({ id: crypto.randomUUID(), createdAt: now, updatedAt: now, target, selection, draft, state: "queued" });
            await change(items => [...items, item]);
            // 入队写入可能跨过删除和撤销；保留消息，但不再绑定旧面板。
            if (generation !== version) return pause(detached);
            if (state.choice === selection) patch({ choice: undefined });
            sender = send;
            void drain();
        },
        pause,
        resume(send: QueueSender) {
            checkWritable();
            if (waiting) throw Error("请先处理当前任务的确认或目标。");
            if (state.items[0]?.state !== "queued") throw Error("请先处理队首消息。");
            detached = undefined;
            sender = send;
            patch({ paused: false, reason: undefined });
            void drain();
        },
        choose(value: AgentQueueSelection) { patch(state.editing ? { editChoice: value } : { choice: value }); },
        expand(expanded: boolean) { patch({ expanded }); },
        edit(editing?: string) {
            if (editing && !state.items.some(m => m.id === editing && ["queued", "needsAttention"].includes(m.state))) return;
            patch({ editing, editChoice: undefined, expanded: true });
            if (!editing) void drain();
        },
        async replace(id: string, draft?: Queued["draft"], selection?: AgentQueueSelection) {
            checkWritable();
            await change(items => {
                const old = items.find(m => m.id === id);
                if (!old || old.state === "dispatching" || draft && old.state === "unconfirmed") throw Error("当前消息不可编辑。");
                return draft ? items.map(m => m !== old ? m : { ...m, draft, selection: selection ?? m.selection, updatedAt: Date.now(), state: "queued", error: undefined })
                    : items.filter(m => m !== old);
            });
            if (state.editing === id) patch({ editing: undefined });
            if (!state.items.length) patch({ paused: false, reason: undefined, expanded: false });
            void drain();
        },
        async clear() {
            pause();
            await serialize(async () => {
                assertIdle();
                if (state.items.length) await records().removeItem(storageKey);
                sender = undefined;
                waiting = false;
                patch({ items: [], paused: false, reason: undefined, editing: undefined, choice: undefined, editChoice: undefined, expanded: false });
            });
        },
    };
    return queue;
}
