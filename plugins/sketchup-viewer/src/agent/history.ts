import { useEffect, useRef, useState } from "react";
import type { AgentAttachment, AgentTextReference, CanvasNodeContext, RunTextAgentResult } from "@infinite-canvas/plugin-sdk";
import type { SketchupToolTrace } from "./tool-trace";

export type SketchupTurnAttachment = Omit<AgentAttachment, "id" | "source"> & Partial<Pick<AgentAttachment, "id" | "source">>;
export type SketchupTurnPart = { kind: "text"; text: string } | { kind: "tool"; call: SketchupToolTrace };
export type SketchupTurn = {
    id: string;
    prompt: string;
    images?: Array<{ name: string; storageKey: string }>;
    attachments?: SketchupTurnAttachment[];
    textReferences?: AgentTextReference[];
    parts?: SketchupTurnPart[];
    metrics?: Pick<RunTextAgentResult, "usage" | "outputTokensPerSecond">;
    result?: { summary: string };
    error?: string;
    retryable?: boolean;
};
export type SketchupThreadContext = { model: string; tokens?: number; summary?: string; throughTurnId?: string };

type Thread = { id: string; updatedAt: number; turns: SketchupTurn[]; context?: SketchupThreadContext };
type History = { activeId: string | null; threads: Thread[] };
type WriteMode = "submit" | "finish";

export function useSketchupHistory(ctx: CanvasNodeContext) {
    const { projectId, signal } = ctx.scope;
    const key = `sketchup-agent-history:${JSON.stringify([projectId, ctx.node.id])}`;
    const [history, setHistory] = useState<History | null>(null);
    const current = useRef<History | null>(null);
    const [failure, setFailure] = useState<{ message: string; mode?: WriteMode }>();
    const [saving, setSaving] = useState(false);
    const writing = useRef(false);
    const unsaved = useRef<History | null>(null);

    function show(next: History) {
        current.current = next;
        setHistory(next);
    }
    async function load(cancelled = () => false) {
        setFailure(undefined);
        try {
            const saved = await ctx.storage.get<History>(key);
            if (signal.aborted || cancelled()) return;
            const params = new URLSearchParams(window.location.search);
            const requested = params.get("agentNode") === ctx.node.id ? params.get("agentThread") : null;
            if (requested && saved?.threads.some(thread => thread.id === requested)) show({ ...saved, activeId: requested });
            else show(saved ?? { activeId: null, threads: [] });
        } catch {
            if (!signal.aborted && !cancelled()) setFailure({ message: "SketchUp Agent 聊天记录暂时无法读取。" });
        }
    }
    useEffect(() => {
        let closed = false;
        void load(() => closed);
        return () => { closed = true; };
    }, [key, signal]);
    async function persist(next: History, mode?: WriteMode) {
        const showBeforeSave = mode === "finish";
        if (writing.current || signal.aborted) return false;
        writing.current = true;
        setSaving(true);
        setFailure(undefined);
        if (showBeforeSave) show(next);
        try {
            await ctx.storage.set(key, next);
            if (signal.aborted) return false;
            if (!showBeforeSave) show(next);
            unsaved.current = null;
            return true;
        } catch {
            if (!signal.aborted) {
                if (showBeforeSave) unsaved.current = next;
                setFailure({ mode, message: mode === "submit" ? "SketchUp Agent 消息暂时无法保存，草稿已保留，请重试发送。" : "SketchUp Agent 聊天记录暂时无法保存。" });
            }
            return false;
        } finally {
            writing.current = false;
            if (!signal.aborted) setSaving(false);
        }
    }
    const active = history?.threads.find(thread => thread.id === history.activeId);
    return {
        active, threads: history?.threads ?? [], ready: Boolean(history), error: failure?.message ?? "", saving,
        canSend: Boolean(history && (!failure || failure.mode === "submit")),
        activeId: () => current.current?.activeId,
        canWrite: () => Boolean(current.current && !unsaved.current && !writing.current),
        retry: () => unsaved.current ? persist(unsaved.current, "finish") : history ? setFailure(undefined) : load(),
        select: (id: string | null) => history && !unsaved.current ? persist({ ...history, activeId: id }) : Promise.resolve(false),
        remove: (id: string) => {
            if (!history || unsaved.current) return Promise.resolve(false);
            const threads = history.threads.filter(item => item.id !== id);
            return persist({ activeId: history.activeId === id ? threads[0]?.id ?? null : history.activeId, threads });
        },
        saveContext(context: SketchupThreadContext) {
            const saved = current.current;
            if (!saved?.activeId) return Promise.resolve(false);
            return persist({ ...saved, threads: saved.threads.map(thread => thread.id === saved.activeId ? { ...thread, context } : thread) }, "finish");
        },
        record(turn: SketchupTurn, mode: WriteMode, context?: SketchupThreadContext) {
            const saved = current.current;
            if (!saved) return Promise.resolve(false);
            const thread = saved.threads.find(item => item.id === saved.activeId);
            const turns = [...(thread?.turns ?? [])];
            const index = turns.findIndex(item => item.id === turn.id);
            if (index === -1) turns.push(turn);
            else turns[index] = turn;
            const next = { id: thread?.id ?? crypto.randomUUID(), updatedAt: Date.now(), turns, context: context ?? thread?.context };
            return persist({ activeId: next.id, threads: [next, ...saved.threads.filter(item => item.id !== next.id)] }, mode);
        },
    };
}
