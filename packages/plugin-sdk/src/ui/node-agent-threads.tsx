import { useEffect, useRef, useState } from "react";
import type { AgentBranchOrigin } from "@infinite-canvas/shared/agent-runtime";
import type { HistoryActions } from "./agent-queue";
import type { CanvasInlinePanel, CanvasNodeContext, NodeQueueInput, NodeQueueDraft } from "../types";
import { proposalMode, type CodexSessionMode } from "@infinite-canvas/shared/agent-runtime";
import type { AgentRound } from "../agent-progress";
import { createNodeAgentQueue } from "../node-agent";

type WriteMode = "submit" | "finish";
type Result = "已完成" | "失败" | "已停止" | "待确认";

export function useNodeAgentThreads<Turn extends { id: string; parts?: unknown[]; round?: AgentRound }, Context, Task = never, Progress = never>(
    ctx: CanvasNodeContext, inline: CanvasInlinePanel | undefined, prefix: string, label: string,
) {
    type Thread = { title?: string; origin?: AgentBranchOrigin; id: string; updatedAt: number; turns: Turn[]; context?: Context };
    type History = { activeId: string | null; threads: Thread[] };
    type Live = { id: string; parts: NonNullable<Turn["parts"]> };
    const { projectId, signal } = ctx.scope;
    const key = `${prefix}:${JSON.stringify([projectId, ctx.node.id])}`;
    const host = inline?.agentRuns;
    const [history, setHistory] = useState<History>();
    const current = useRef<History | undefined>(undefined);
    const [failure, setFailure] = useState<{ message: string; mode?: WriteMode }>();
    const [saving, setSaving] = useState(false);
    const writes = useRef<Promise<boolean> | undefined>(undefined);
    const unsaved = useRef(false);
    const [enqueue] = useState(() => host?.enqueue ?? createNodeAgentQueue());
    const [, refresh] = useState(0);
    const draw = () => { if (!signal.aborted) refresh(value => value + 1); };
    const [initialId] = useState(() => crypto.randomUUID());
    const draft = useRef<string>(initialId);
    const selected = history?.activeId ?? draft.current;
    const requested = host?.requested;
    const shown = !!inline?.visible;
    const anchored = !!inline?.target;
    useEffect(() => {
        if (anchored) return host?.show(selected);
    }, [anchored, selected]);
    const visited = useRef<string | undefined>(undefined);

    function show(next: History) {
        current.current = next;
        setHistory(next);
    }
    async function load(cancelled = () => false) {
        setFailure(undefined);
        try {
            const saved = await ctx.storage.get<History>(key);
            if (!signal.aborted && !cancelled()) show(saved ?? { activeId: null, threads: [] });
        } catch {
            if (!signal.aborted && !cancelled()) setFailure({ message: `${label} 聊天记录暂时无法读取。` });
        }
    }
    useEffect(() => {
        let closed = false;
        void load(() => closed);
        return () => { closed = true; };
    }, [key, signal]);
    useEffect(() => {
        if (!requested || visited.current === requested.key || !history?.threads.some(t => t.id === requested.threadId)) return;
        visited.current = requested.key;
        show({ ...history, activeId: requested.threadId });
    }, [requested, history]);

    // 更新内存快照后再串行落盘，迟到回执不能恢复旧的选中项或覆盖其他对话。
    function persist(next: History, mode?: WriteMode) {
        if (signal.aborted) return Promise.resolve(false);
        const before = current.current;
        show(next);
        setSaving(true);
        const write: Promise<boolean> = (writes.current ?? Promise.resolve(true)).then(async () => {
            if (signal.aborted) return false;
            try {
                await ctx.storage.set(key, next);
                unsaved.current = false;
                if (!signal.aborted) setFailure(undefined);
                return !signal.aborted;
            } catch {
                if (!signal.aborted) {
                    if (mode !== "finish" && current.current === next && before) show(before);
                    else unsaved.current = true;
                    setFailure({ mode, message: mode === "submit" ? `${label} 消息暂时无法保存，草稿已保留，请重试发送。` : `${label} 聊天记录暂时无法保存。` });
                }
                return false;
            } finally {
                if (writes.current === write) { writes.current = undefined; if (!signal.aborted) setSaving(false); }
            }
        });
        writes.current = write;
        return write;
    }
    function createSlot(id: string) {
        const running = { current: null as AbortController | null };
        const task = { current: null as Task | null };
        let round: ((id: string) => AgentRound["supplements"]) | undefined;
        const slot = {
            id, startedAt: 0, queued: false, active: undefined as AbortSignal | undefined, running, task, status: "", liveTurn: null as Live | null, compactNotice: "", taskProgress: null as Progress | null,
            setStatus(value: string) { slot.status = value; draw(); },
            setLiveTurn(value: Live | null) { slot.liveTurn = value; draw(); },
            setCompactNotice(value: string) { slot.compactNotice = value; draw(); },
            setTaskProgress(value: Progress | null) { slot.taskProgress = value; draw(); },
            invalidateTask() { task.current = null; slot.setTaskProgress(null); },
            begin(controller: AbortController, active: AbortSignal, delegated = false, modify = true, dispatchId?: string) {
                if (running.current) throw new Error("当前会话正在运行");
                const run = host?.start(id, controller, delegated, dispatchId);
                round = run?.round;
                run?.onSupplements?.(async () => {
                    const turn = current.current?.threads.find(t => t.id === id)?.turns.at(-1);
                    if (!turn?.round || turn.round.endedAt || running.current !== controller || !await slot.record(turn, "finish")) throw Error("补充记录保存失败");
                });
                run?.onQuestions?.(record => {
                    const turn = current.current?.threads.find(t => t.id === id)?.turns.at(-1);
                    if (!turn?.round || turn.round.endedAt || active.aborted || running.current !== controller) return;
                    const questions = [...(turn.round.questions ?? []), record];
                    void slot.record({ ...turn, round: { ...turn.round, questions } }, "finish");
                });
                running.current = controller;
                slot.active = active;
                slot.startedAt = Date.now();
                // 委派在到达宿主时已排队，手动修改共用该节点的队列。
                const ticket = modify && !(delegated && host) ? enqueue(active) : undefined;
                slot.queued = !!ticket?.queued;
                if (ticket?.queued) run?.status("排队中");
                return {
                    prepare: run?.prepare,
                    consumeDraft(interaction: CodexSessionMode | undefined, consume: () => void) {
                        if (proposalMode(interaction) !== "goal" || !run?.onProposalAccepted) {
                            if ((current.current?.activeId ?? draft.current) === id) consume();
                            return;
                        }
                        run.onProposalAccepted(() => {
                            if ((current.current?.activeId ?? draft.current) === id && !active.aborted) consume();
                        });
                    },
                    async wait() {
                        if (ticket?.queued) slot.setStatus("排队中");
                        await ticket?.wait();
                        active.throwIfAborted();
                        slot.queued = false;
                        run?.status("运行中");
                        slot.setStatus("生成中");
                    },
                    finish(result: Result) {
                        slot.active = undefined;
                        running.current = null;
                        slot.status = "";
                        slot.liveTurn = null;
                        ticket?.release();
                        run?.finish(active.aborted ? "已停止" : result);
                        draw();
                    },
                };
            },
            record(turn: Turn, mode: WriteMode, context?: Context, delegated = false) {
                const saved = current.current;
                if (!saved) return Promise.resolve(false);
                const thread = saved.threads.find(t => t.id === id);
                const turns = [...(thread?.turns ?? [])];
                const index = turns.findIndex(t => t.id === turn.id);
                if (index < 0) turns.push(turn);
                else {
                    const questions = turns[index].round?.questions;
                    turns[index] = questions && turn.round?.endedAt ? { ...turn, round: { ...turn.round, questions } } : turn;
                }
                const item = turns[index < 0 ? turns.length - 1 : index];
                if (item.round && round) {
                    const roundId = item.round.roundId ?? thread?.turns[index]?.round?.roundId ?? item.id;
                    const supplements = round(roundId);
                    turns[index < 0 ? turns.length - 1 : index] = { ...item, round: { ...item.round, roundId, supplements } };
                }
                const next = { ...thread, id, updatedAt: Date.now(), turns, context: context ?? thread?.context };
                const activeId = mode === "submit" && !delegated && !saved.activeId && draft.current === id ? id : saved.activeId;
                return persist({ activeId, threads: [next, ...saved.threads.filter(t => t.id !== id)] }, mode);
            },
        };
        return slot;
    }
    const slots = useRef(new Map<string, ReturnType<typeof createSlot>>());
    function forThread(id: string) {
        let slot = slots.current.get(id);
        if (!slot) { slot = createSlot(id); slots.current.set(id, slot); }
        return slot;
    }
    function busy(id: string) { return !!slots.current.get(id)?.running.current; }
    // 节点跟随实际执行的会话，切换历史不会把排队项或空闲会话当作当前进度。
    const runningSlots = [...slots.current.values()].filter(slot => slot.active && !slot.active.aborted);
    const activity = runningSlots.find(slot => !slot.queued) ?? runningSlots[0];
    return {
        async delivery(threadId: string, messageId: string, files: import("@infinite-canvas/shared/agent-artifact").AgentArtifact[] = []) {
            const artifacts = [...files];
            try {
                const saved = await ctx.models.registerAgentArtifacts({ nodeId: ctx.node.id, threadId, messageId });
                for (const file of saved) {
                    if (!artifacts.some(item => item.digest === file.digest && item.name === file.name)) artifacts.push(file);
                }
                return { artifacts };
            } catch {
                return { artifacts, error: "节点已保存，但未能登记交付文件，请从节点下载原件。" };
            }
        },
        lookup: (id: string) => current.current?.threads.find(t => t.id === id),
        async branch(id: string, origin: AgentBranchOrigin, turns: Turn[]) {
            const saved = current.current;
            if (!saved || unsaved.current || busy(selected) || saved.activeId !== selected) throw Error("原对话已改变");
            const target = { id, title: `${origin.sourceTitle} · 分支`, origin, turns, updatedAt: Date.now() };
            if (!await persist({ activeId: id, threads: [target, ...saved.threads.filter(t => t.id !== id)] })) throw Error("分支保存失败");
        },
        questions: host?.questions?.(selected),
        activity, selected, forThread, busy, show: shown ? host?.show : undefined, anyRunning: () => [...slots.current.keys()].some(busy),
        status: (id: string) => host?.status(id), requested,
        active: history?.threads.find(t => t.id === selected), threads: history?.threads ?? [], ready: !!history, error: failure?.message ?? "", saving,
        canSend: Boolean(history && (!failure || failure.mode === "submit")),
        canWrite: () => !!current.current && !unsaved.current,
        retry: () => unsaved.current && current.current ? persist(current.current, "finish") : history ? setFailure(undefined) : load(),
        select(id: string | null) {
            if (!current.current || unsaved.current) return Promise.resolve(false);
            if (!id) draft.current = crypto.randomUUID();
            return persist({ ...current.current, activeId: id });
        },
        async remove(id: string) {
            const saved = current.current;
            if (!saved || unsaved.current || busy(id)) return false;
            if (host?.removeQueue && !await host.removeQueue(id)) return false;
            if (saved !== current.current || busy(id)) return false;
            const threads = saved.threads.filter(t => t.id !== id);
            if (draft.current === id) draft.current = crypto.randomUUID();
            const ok = await persist({ activeId: saved.activeId === id ? threads[0]?.id ?? null : saved.activeId, threads });
            if (ok) slots.current.delete(id);
            return ok;
        },
        saveContext(context: Context) {
            const saved = current.current;
            if (!saved) return Promise.resolve(false);
            return persist({ ...saved, threads: saved.threads.map(t => t.id === selected ? { ...t, context } : t) }, "finish");
        },
    };
}

export function useNodeConversation<T extends { id: string; prompt: string; round?: AgentRound }>(inline: CanvasInlinePanel | undefined, history: {
    selected: string; active?: { title?: string; turns: T[] }; busy(id: string): boolean;
    lookup(id: string): unknown; branch(id: string, origin: AgentBranchOrigin, turns: T[]): Promise<void>;
}, input: Omit<NodeQueueInput, "id"> & { original(turn: T): NodeQueueDraft }) {
    const host = inline?.agentRuns;
    const id = history.selected;
    const drafts = useRef(new Map<string, NodeQueueDraft>());
    const latest = useRef(input);
    latest.current = input;
    const queue = host?.useQueue?.({ ...input, id,
        recorded: key => !!history.active?.turns.some(t => t.id === key),
        activeReferences() {
            const turn = history.active?.turns.at(-1);
            return turn && !turn.round?.endedAt ? input.original(turn) : undefined;
        },
    });
    const actions = new Map<string, HistoryActions>();
    const source = history.active;
    let last: HistoryActions | undefined;
    if (!id.startsWith("delegate:") && source && host?.branch && !history.busy(id)) {
        for (const [index, turn] of source.turns.entries()) {
            const first = turn.round?.roundId ?? turn.id;
            if (source.turns[index + 1]?.round?.roundId === first) continue;
            const start = source.turns.findIndex(t => t.id === first);
            if (start < 0) continue;
            const user = source.turns[start];
            const available = !!input.session?.codex?.hasThread && !input.session.missing && !!turn.round?.roundId && !turn.round.recordOnly && turn.round.outcome === "done" && !!turn.round.endedAt;
            const branch = (position: "before" | "after", native: boolean) => host.branch!({
                id, roundId: user.id, position, native, title: source.title || source.turns[0].prompt,
                valid: () => history.lookup(id) === source && !history.busy(id),
                async save(next, origin) {
                    drafts.current.set(id, latest.current.draft);
                    const turns = source.turns.slice(0, position === "before" ? start : index + 1);
                    await history.branch(next, origin, native ? turns : turns.map(t => t.round ? { ...t, round: { ...t.round, recordOnly: true } } : t));
                    input.restore(position === "before" ? input.original(user) : { text: "", attachments: [], textReferences: [] });
                },
            });
            last = { text: user.prompt, edit: () => void branch("before", available && start > 0),
                editRecord: available && start > 0 ? () => void branch("before", false) : undefined,
                record: () => void branch("after", false), fork: available ? () => void branch("after", true) : undefined };
            actions.set(first, last);
        }
    }
    return { queue: id.startsWith("delegate:") ? undefined : queue, actions, last,
        restore(next: string | null) {
            if (next === id) return true;
            if (history.lookup(id)) drafts.current.set(id, input.draft);
            const draft = next && drafts.current.get(next);
            if (!draft) return false;
            drafts.current.delete(next!);
            input.restore(draft);
            return true;
        },
    };
}
