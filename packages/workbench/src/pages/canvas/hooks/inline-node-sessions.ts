import type { CanvasNodeDefinition } from "@infinite-canvas/plugin-sdk";

export type InlineNodeSession = {
    id: string;
    version: number;
    definition: CanvasNodeDefinition;
    controller: AbortController;
    signal: AbortSignal;
    target: HTMLElement | null;
    active: boolean;
};

export function createInlineNodeSessions(projectSignal: AbortSignal) {
    let version = 0;
    let sessions = new Map<string, InlineNodeSession>();
    const listeners = new Set<() => void>();
    function publish(next: Map<string, InlineNodeSession>) {
        sessions = next;
        for (const listener of listeners) listener();
    }
    function update(id: string, definition: CanvasNodeDefinition, change: { target?: HTMLElement | null; active?: true }) {
        if (projectSignal.aborted) return;
        const current = sessions.get(id);
        if (current?.definition === definition) {
            if ((change.target === undefined || change.target === current.target) && (!change.active || current.active)) return;
            publish(new Map(sessions).set(id, { ...current, ...change }));
        } else if (change.target || change.active) {
            current?.controller.abort();
            const controller = new AbortController();
            publish(new Map(sessions).set(id, {
                id, version: ++version, definition, controller, signal: AbortSignal.any([projectSignal, controller.signal]),
                target: change.target ?? null, active: Boolean(change.active),
            }));
        }
    }
    function remove(id: string, owner: AbortSignal) {
        const record = sessions.get(id);
        if (record?.signal !== owner) return;
        const next = new Map(sessions);
        next.delete(id);
        record.controller.abort();
        publish(next);
    }
    return {
        update, remove,
        subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        getSnapshot: () => sessions,
    };
}
