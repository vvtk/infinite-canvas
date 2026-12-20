import { pruneMessages, type ModelMessage } from "ai";
import { proposalMode } from "@infinite-canvas/shared/agent-runtime";
import type { AgentBranchOrigin, AgentSessionBinding } from "@infinite-canvas/shared/agent-runtime";
import { displayReferences } from "@infinite-canvas/shared/agent-references";
import type { AgentRound } from "@infinite-canvas/plugin-sdk";
import { getSession, getSessionSignal } from "@workbench/features/llmroam/session-context";
import { agentRun } from "@workbench/stores/use-agent-runs";
import { branching, messageQueue } from "@workbench/stores/use-agent-queue";
import { assignProject, ownerOf } from "@workbench/stores/use-creative-project-store";
import { storage } from "../storage/runtime";
import { streamAgent } from "./local";
import { toast } from "sonner";

type Item = { id: string; role: string; text?: string; phase?: string; status?: string; round?: AgentRound };
export function historyRounds<T extends Item>(items: T[]) {
    const rounds: { user: T; end: number; reply?: T; native: boolean }[] = [];
    let current: typeof rounds[number] | undefined;
    for (const [index, item] of items.entries()) {
        if (item.role === "user") {
            current = { user: item, end: index, native: false };
            rounds.push(current);
        }
        if (!current) continue;
        current.end = index;
        if (item.role === "assistant" && item.phase !== "commentary" && item.status !== "failed") current.reply = item;
        if (item.round) current.native = !item.round.recordOnly && item.round.roundId === current.user.id && item.round.outcome === "done" && !!item.round.endedAt;
    }
    return rounds;
}
export function visibleMessages(items: Item[]) {
    return items.flatMap(item => {
        const result: {role: "user" | "assistant"; content: string}[] = [];
        if ((item.role === "user" || item.role === "assistant") && item.text && item.phase !== "commentary" && item.status !== "failed") {
            result.push({ role: item.role, content: displayReferences(item.text) });
        }
        for (const extra of item.round?.supplements ?? []) if (!extra.unconfirmed && extra.text) result.push({ role: "user", content: displayReferences(extra.text) });
        return result;
    });
}


export function roundSelection(binding: AgentSessionBinding, textModel: string): AgentRound["selection"] {
    return binding.engineId === "system" ? { engine: "system", model: textModel }
        : { engine: "codex", model: binding.model, effort: binding.effort, mode: proposalMode(binding.interaction) };
}

// 只恢复该回合的选择，不复制旧线程、目标或权限。
export function branchHistory<T extends Item>(items: T[], messages: ModelMessage[], binding: AgentSessionBinding, edit?: AgentRound) {
    const choice = edit?.selection;
    if (binding.engineId === "codex" && choice?.engine === "codex") {
        binding = { ...binding, model: choice.model, effort: choice.effort, interaction: choice.mode && { mode: choice.mode } };
    } else if (binding.engineId === "system" && choice?.engine === "system") {
        binding = { ...binding, textModel: choice.model };
    }
    const last = items.findLast(item => item.round)?.round;
    const end = last?.messageEnd;
    // 创作会话压缩后 messages 的前缀已被替换。禁止用旧位置截取新的摘要。
    if (binding.engineId === "system" && last?.outcome === "done" && end && end <= messages.length && messages[0]?.role === "user") {
        const prefix = pruneMessages({ messages: messages.slice(0, end), reasoning: "all" });
        const calls = new Set<string>();
        const paired = prefix.every(message => {
            if (message.role === "system") return false;
            if (typeof message.content === "string") return true;
            return message.content.every(part => {
                if (part.type === "tool-call") calls.add(part.toolCallId);
                if (part.type === "tool-result") return calls.delete(part.toolCallId);
                return part.type !== "tool-approval-request" && part.type !== "tool-approval-response";
            });
        });
        if (paired && !calls.size && prefix.length === end) return { binding, items, messages: prefix };
    }
    return { binding, items: items.map(item => item.round?.messageEnd ? { ...item, round: { ...item.round, messageEnd: undefined } } : item), messages: visibleMessages(items) };
}

export async function createBranch(options: {
    key: string; sessionId: string; title: string; binding: AgentSessionBinding; roundId: string;
    position: "before" | "after"; native: boolean; canvasId?: string; nodeId?: string; cad?: boolean; sketchup?: boolean;
    session(id: string): string; valid(): boolean;
    save(id: string, binding: AgentSessionBinding, origin: AgentBranchOrigin): Promise<void>;
}) {
    const { key, sessionId, title, binding, roundId, position, native, canvasId, nodeId, cad } = options;
    if (branching.has(key)) return;
    branching.add(key);
    const signal = getSessionSignal();
    try {
        const queue = messageQueue(key);
        await queue.load();
        function check() {
            signal.throwIfAborted();
            if (agentRun(key) || !options.valid()) throw Error("当前对话有任务或记录已变化，请核对后再创建分支。");
            if (queue.state.editing || queue.state.items.some(m => m.state === "dispatching" || m.state === "unconfirmed")) throw Error("请先完成队列编辑或核对提交结果。");
            if (queue.state.items.length && !queue.state.paused) throw Error("请先暂停消息队列，再创建分支。");
        }
        check();
        const warning = options.sketchup ? "将复制当前已保存的 SKP，未保存修改不会复制，也不会恢复历史模型。" : cad ? "将复制当前已保存的 DWG，未保存修改不会复制，也不会恢复历史图纸。" : nodeId ? "后续操作仍会修改当前节点。若需要独立结果，请先复制节点。" : "画布和工作文件不会回滚。";
        if (!window.confirm(`${position === "before" ? "编辑并新建分支，不自动发送。" : native ? "从此回合创建原生分支？" : "基于此处记录新建对话？"}\n${native ? "" : "仅使用可见历史，不继承原生上下文、目标和审批。\n"}${warning}`)) return;
        const token = "branch-operation:" + JSON.stringify([getSession().userId, key, roundId, position, native]);
        const records = storage.workspacePreferences ?? storage.state;
        const op = await records.getItem<{ id: string; operationId: string }>(token) ?? { id: crypto.randomUUID(), operationId: crypto.randomUUID() };
        await records.setItem(token, op);
        const { id, operationId } = op;
        const project = ownerOf(canvasId ? `canvas:${canvasId}` : `session:${sessionId}`)?.id;
        if (!canvasId && project) await assignProject(`session:${id}`, project);
        check();
        let next: AgentSessionBinding = binding.engineId === "system" ? binding : { engineId: "codex", model: binding.model, groupId: binding.groupId, effort: binding.effort };
        if (native) {
            const source = options.session(sessionId);
            const member = canvasId ? `canvas:${canvasId}` : `session:${sessionId}`;
            const fork = { targetSessionId: options.session(id), operationId, roundId, position };
            try {
                await streamAgent("fork", { mode: "fork", binding, sessionId: source, member, fork }, event => {
                    if (event.type === "binding") next = event.binding;
                }, signal);
                if (next.engineId !== "codex" || !next.nativeThreadId) throw Error();
            } catch { throw Error("当前对话无法确认原生分支，可选择基于历史记录新建对话。"); }
        }
        check();
        await options.save(id, next, { sourceSessionId: sessionId, sourceTitle: title, sourceRoundId: roundId, position, kind: native ? "native" : "record" });
        await records.removeItem(token).catch(() => toast.warning("请核对已保存的分支，不要重复创建。"));
    } catch (error) {
        if (!signal.aborted) toast.error(error instanceof Error && /^[\u4e00-\u9fff]/.test(error.message) ? error.message : "新分支尚未保存成功，原对话未被修改。");
    } finally { branching.delete(key); }
}

export function branchActions<T extends Item>(items: T[], native: boolean, start: (user: T, items: T[], position: "before" | "after", native: boolean) => void) {
    const actions = new Map<string, import("@infinite-canvas/plugin-sdk/ui/agent-queue").HistoryActions>();
    let fork: (() => void) | undefined, record: (() => void) | undefined;
    let previous = 0;
    for (const round of historyRounds(items)) {
        const { user, end, reply } = round;
        const offset = previous;
        previous = end + 1;
        const available = native && round.native;
        const fromRecord = (position: "before" | "after") => start(user, items.slice(0, position === "before" ? offset : end + 1)
            .map(item => item.round ? { ...item, round: { ...item.round, recordOnly: true } } : item), position, false);
        const editRecord = () => fromRecord("before");
        const edit = available && offset > 0 ? () => start(user, items.slice(0, offset), "before", true) : editRecord;
        record = () => fromRecord("after");
        fork = available ? () => start(user, items.slice(0, end + 1), "after", true) : undefined;
        actions.set(user.id, { text: user.text, edit, editRecord: edit === editRecord ? undefined : editRecord, record, fork });
        if (reply) actions.set(reply.id, { text: reply.text, record, fork });
    }
    return { actions, record, fork };
}
