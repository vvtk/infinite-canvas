import { branching, isQueueDeleting, messageQueue, nodeRemoved } from "./use-agent-queue";
import type { AgentDispatchOutcome } from "@infinite-canvas/shared/agent-runtime";
import type { PendingQuestionState } from "@workbench/components/agent/codex-questions";
import type { AgentRuntimeSnapshot, CodexGoal, CodexSessionMode, QuestionRecord } from "@infinite-canvas/shared/agent-runtime";
import { create } from "zustand";
import { useLayoutEffect } from "react";
import { toast } from "sonner";
import { getSession, getSessionSignal, subscribe } from "@workbench/features/llmroam/session-context";
import type { AgentChatItem } from "./use-agent-chat-store";
import { beginProjectRun } from "./use-creative-project-store";
import { retainCanvas } from "@workbench/lib/canvas/live-sessions";

type Target = { threadId: string; projectId?: string; nodeId?: string; delegated?: boolean };
type Status = "运行中" | "排队中" | "等待回答" | "等待审批" | "待确认" | "已完成" | "失败" | "已停止" | "目标已暂停" | "目标待继续" | "目标遇到阻塞" | "当前用量受限" | "目标预算已用完" | "目标已中断";
export const runKey = ({ projectId, nodeId, threadId }: Target) => JSON.stringify([projectId, nodeId, threadId]);
export const createKey = (threadId: string) => runKey({ threadId });
export const chatKey = (projectId: string, threadId: string) => runKey({ projectId, threadId });
const visible = new Set<string>();
let openThread: (url: string) => void;
export function bindAgentNavigation(navigate: (url: string) => void) { openThread = navigate; }
export function openCreationThread(id: string) { openThread(`/create?session=${encodeURIComponent(id)}`); }
export function isAgentVisible(key: string) { return visible.has(key) && !document.hidden; }
export function showAgent(key: string) {
    visible.add(key);
    return () => { visible.delete(key); };
}
export function useVisibleAgent(key?: string) {
    useLayoutEffect(() => {
        if (!key) return;
        return showAgent(key);
    }, [key]);
}
export type AgentRun = Target & {
    selection?: import("@infinite-canvas/shared/agent-runtime").AgentQueueSelection;
    outcome?: AgentDispatchOutcome;
    roundId?: string;
    supplements?: import("@infinite-canvas/plugin-sdk").AgentRound["supplements"];
    pauseGoal?(): Promise<void>;
    goalOutcome?: Status;
    saveSupplements?(): Promise<unknown>;
    recordQuestions?(record: QuestionRecord): void;
    acceptDraft?(): void;
    applyNextMode?(): void;
    key: string; controller: AbortController; done: Promise<void>;
    update(patch: LiveState): void;
    status(status: Status): void;
    finish(status?: Status): void;
};
export type ProposalDecision = { action: "accept" | "skip" | "close" } | { action: "revise"; text: string };
export type PlanApprovalState = {
    single?: boolean; mode: "plan" | "goal"; text: string; model: string; effort?: string;
    decide(decision: ProposalDecision): void;
};
type LiveState = {
    steer?(text: string, images: string[], displayText?: string, documents?: import("@infinite-canvas/shared/agent-document").AgentDocument[]): Promise<void>;
    steering?: boolean;
    supplements?: AgentRun["supplements"];
    uncertain?: string;
 goal?: CodexGoal; pendingQuestions?: PendingQuestionState[]; pendingPlan?: PlanApprovalState; liveItems?: AgentChatItem[]; compacting?: boolean; nextMode?: CodexSessionMode };
type State = {
    snapshots: Record<string, { nativeThreadId?: string; value: AgentRuntimeSnapshot } | undefined>;
    runs: Record<string, AgentRun | undefined>;
    live: Record<string, LiveState | undefined>;
    statuses: Record<string, Status | undefined>;
};
export const useAgentRuns = create<State>(() => ({ runs: {}, live: {}, statuses: {}, snapshots: {} }));
let sessionKey = getSession().key;
subscribe(() => {
    if (sessionKey === getSession().key) return;
    sessionKey = getSession().key;
    useAgentRuns.setState({ snapshots: {}, statuses: {} });
});
export const agentRun = (key: string) => useAgentRuns.getState().runs[key];
export async function stopAgentRun(run?: AgentRun) {
    if (!run || run.controller.signal.aborted) return;
    if (!run.pauseGoal) return run.controller.abort();
    try { await run.pauseGoal(); }
    catch { toast.error("未确认目标暂停状态，已中断本轮，请重新核对目标。"); }
    finally { run.controller.abort(); }
}
export const canvasRuns = (id?: string) => Object.values(useAgentRuns.getState().runs).filter((run): run is AgentRun => !!run?.projectId && (!id || run.projectId === id));

export function startAgentRun(target: Target, title: string, controller = new AbortController()): AgentRun {
    const key = runKey(target);
    // 委派任务没有自己的消息队列，也不能在删除期间重新启动。
    if (isQueueDeleting(key)) throw Error("正在删除，无法启动任务。");
    if (target.projectId && target.nodeId && nodeRemoved(target.projectId, target.nodeId)) throw Error("原画布节点已移除，无法启动任务。");
    if (branching.has(key)) throw Error("当前会话正在创建分支");
    if (agentRun(key)) throw new Error("当前会话正在运行");
    const queue = !target.delegated ? messageQueue(key) : undefined;
    queue?.start();
    const { projectId, nodeId, threadId } = target;
    const release = projectId ? retainCanvas(projectId) : undefined;
    const end = beginProjectRun(projectId ? `canvas:${projectId}` : `session:${threadId}`);
    const account = getSessionSignal();
    const stop = () => controller.abort();
    const owner = getSession();
    const unsubscribe = subscribe(() => { if (getSession() !== owner) stop(); });
    account.addEventListener("abort", stop, { once: true });
    if (account.aborted) stop();
    let resolve!: () => void;
    const done = new Promise<void>(r => { resolve = r; });
    const url = projectId ? `/canvas/${encodeURIComponent(projectId)}?` + new URLSearchParams(nodeId ? { agentNode: nodeId, agentThread: threadId } : { thread: threadId })
        : `/create?session=${encodeURIComponent(threadId)}`;
    const run: AgentRun = {
        ...target, key, controller, done,
        update(patch) {
            if (agentRun(key) !== run) return;
            useAgentRuns.setState(s => ({ live: { ...s.live, [key]: { ...s.live[key], ...patch } } }));
        },
        status(status) {
            const live = useAgentRuns.getState().live[key];
            if (status === "运行中" || status === "待确认") {
                if (live?.pendingQuestions?.length) status = "等待回答";
                else if (live?.pendingPlan) status = "待确认";
            }
            if (agentRun(key) !== run || useAgentRuns.getState().statuses[key] === status) return;
            useAgentRuns.setState(s => ({ statuses: { ...s.statuses, [key]: status } }));
            if (!target.delegated && !account.aborted && !isAgentVisible(key) && ["等待回答", "等待审批", "待确认", "已完成", "失败", "目标待继续", "目标遇到阻塞", "当前用量受限", "目标预算已用完", "目标已中断"].includes(status)) {
                toast(`${title} · ${status}`, { action: { label: "返回会话", onClick: () => { if (!account.aborted) openThread(url); } } });
            }
        },
        finish(status = "已完成") {
            if (agentRun(key) !== run) return;
            run.status(status === "失败" && !controller.signal.aborted ? status
                : run.goalOutcome ?? (controller.signal.aborted ? "已停止" : status));
            unsubscribe();
            account.removeEventListener("abort", stop);
            useAgentRuns.setState(state => {
                const runs = { ...state.runs }, live = { ...state.live };
                delete runs[key]; delete live[key];
                const entry = state.snapshots[key];
                const saved = entry?.value;
                if (!saved || !controller.signal.aborted) return { runs, live };
                const value = { ...saved, draft: undefined, retry: undefined,
                    search: saved.search?.status === "running" ? undefined : saved.search,
                    compaction: saved.compaction?.status === "running" ? undefined : saved.compaction };
                return { runs, live, snapshots: { ...state.snapshots, [key]: { ...entry, value } } };
            });
            if (!account.aborted && getSession() === owner) {
                const outcome = controller.signal.aborted ? "stopped" : status === "失败" ? "failed" : run.outcome ??
                    (run.goalOutcome === "待确认" || status === "待确认" || status === "运行中" ? "waiting"
                        : run.goalOutcome || status !== "已完成" ? "paused" : "completed");
                queue?.finish(outcome);
            }
            end(); release?.(); resolve();
            if (!account.aborted && getSession() === owner) run.applyNextMode?.();
        },
    };
    useAgentRuns.setState(s => ({ runs: { ...s.runs, [key]: run }, statuses: { ...s.statuses, [key]: "运行中" } }));
    return run;
}
