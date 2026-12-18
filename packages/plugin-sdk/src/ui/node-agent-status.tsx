import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { AgentElapsed } from "./agent-process";
import type { CanvasNodeContext } from "../types";

type Activity = { threadId?: string; startedAt?: number; text: string; running: boolean; error: boolean; owner: AbortSignal; previewKey?: string };
const activities = new Map<string, Activity>();
const changes = new EventTarget();
const nodeKey = (ctx: CanvasNodeContext) => JSON.stringify([ctx.scope.projectId, ctx.node.id]);
export const savingNodeStatus = "正在保存到节点";

export function useNodeAgentStatus(ctx: CanvasNodeContext, text: string, running: boolean, error = false, task?: { id: string; startedAt: number }) {
    const threadId = task?.id, startedAt = task?.startedAt;
    const key = nodeKey(ctx);
    const { signal } = ctx.scope;
    const storageKey = ctx.node.metadata?.storageKey;
    useLayoutEffect(() => {
        const clear = () => {
            if (activities.get(key)?.owner !== signal) return;
            activities.delete(key);
            changes.dispatchEvent(new Event(key));
        };
        signal.addEventListener("abort", clear, { once: true });
        return () => { signal.removeEventListener("abort", clear); clear(); };
    }, [key, signal]);
    useLayoutEffect(() => {
        if (signal.aborted) return;
        const current = activities.get(key);
        if (text || running) {
            // 写入回执前一直用已保存的预览。
            const previewKey = current?.owner === signal && current.threadId === threadId && current.startedAt === startedAt ? current.previewKey : storageKey;
            activities.set(key, { threadId, startedAt, text: text || "生成中", running, error, owner: signal, previewKey });
        } else if (current?.owner === signal) activities.delete(key);
        else return;
        changes.dispatchEvent(new Event(key));
    }, [key, signal, text, running, error, storageKey, threadId, startedAt]);
}

function useNodeAgentActivity(ctx: CanvasNodeContext) {
    const key = nodeKey(ctx);
    const store = useMemo(() => ({
        subscribe(listener: () => void) {
            changes.addEventListener(key, listener);
            return () => changes.removeEventListener(key, listener);
        },
        snapshot: () => activities.get(key),
    }), [key]);
    return useSyncExternalStore(store.subscribe, store.snapshot);
}

export function useNodeAgentPreviewKey(ctx: CanvasNodeContext) {
    const activity = useNodeAgentActivity(ctx);
    return activity ? activity.previewKey : ctx.node.metadata?.storageKey;
}

export function NodeAgentStatus({ ctx }: { ctx: CanvasNodeContext }) {
    const activity = useNodeAgentActivity(ctx);
    if (!activity) return null;
    const { text, running, error } = activity;
    const { theme } = ctx;
    return <div className={running
        ? "pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 overflow-hidden rounded-[inherit] px-4 text-center"
        : "pointer-events-none absolute inset-x-2 bottom-2 z-10 rounded-md px-2 py-1 text-center"}
        role={error ? "alert" : "status"} title={text}
        style={{ background: running ? theme.node.fill : theme.toolbar.panel, color: error ? "var(--destructive)" : theme.node.text }}>
        {running && <div aria-hidden className="size-10 shrink-0 rounded-full border-2 motion-safe:animate-spin" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />}
        <span className={`${running ? "overflow-hidden" : "line-clamp-3"} min-h-0 max-w-full wrap-anywhere text-[10px] tracking-[0.1em]`}>{text}</span>
        {running && activity.startedAt !== undefined && <span className="-mt-2 text-[10px]" style={{ color: theme.node.muted }}>
            已用时 <AgentElapsed startedAt={activity.startedAt} />
        </span>}
    </div>;
}
