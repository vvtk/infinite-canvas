import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import type { CanvasNodeContext } from "../types";

type Activity = { text: string; running: boolean; error: boolean; owner: AbortSignal };
const activities = new Map<string, Activity>();
const changes = new EventTarget();
const nodeKey = (ctx: CanvasNodeContext) => JSON.stringify([ctx.scope.projectId, ctx.node.id]);
export const savingNodeStatus = "正在保存到节点";

export function useNodeAgentStatus(ctx: CanvasNodeContext, text: string, running: boolean, error = false) {
    const key = nodeKey(ctx);
    const { signal } = ctx.scope;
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
        if (text || running) activities.set(key, { text: text || "生成中", running, error, owner: signal });
        else if (activities.get(key)?.owner === signal) activities.delete(key);
        else return;
        changes.dispatchEvent(new Event(key));
    }, [key, signal, text, running, error]);
}

export function NodeAgentStatus({ ctx }: { ctx: CanvasNodeContext }) {
    const key = nodeKey(ctx);
    const store = useMemo(() => ({
        subscribe(listener: () => void) {
            changes.addEventListener(key, listener);
            return () => changes.removeEventListener(key, listener);
        },
        snapshot: () => activities.get(key),
    }), [key]);
    const activity = useSyncExternalStore(store.subscribe, store.snapshot);
    if (!activity) return null;
    const { text, running, error } = activity;
    const { theme } = ctx;
    return <div className={running
        ? "pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 rounded-[inherit] px-4 text-center"
        : "pointer-events-none absolute inset-x-2 bottom-2 z-10 rounded-md px-2 py-1 text-center"}
        role={error ? "alert" : "status"} title={text}
        style={{ background: running ? theme.node.fill : theme.toolbar.panel, color: error ? "var(--destructive)" : theme.node.text }}>
        {running && <div aria-hidden className="size-10 rounded-full border-2 motion-safe:animate-spin" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />}
        <span className="line-clamp-3 max-w-full break-words text-[10px] tracking-[0.1em]">{text}</span>
    </div>;
}
