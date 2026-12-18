import { createNodeAgentQueue, type CanvasNodeDefinition, type NodeAgentRun, type NodeAgentDelegation, type NodeAgentInput, type NodeAgentResult } from "@infinite-canvas/plugin-sdk";

export type InlineNodeSession = {
    id: string;
    version: number;
    definition: CanvasNodeDefinition;
    controller: AbortController;
    signal: AbortSignal;
    target: HTMLElement | null;
    active: boolean;
    delegation?: NodeAgentDelegation;
    enqueue: ReturnType<typeof createNodeAgentQueue>;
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
                enqueue: createNodeAgentQueue(), target: change.target ?? null, active: Boolean(change.active),
            }));
        }
    }
    async function delegate(definition: CanvasNodeDefinition, input: NodeAgentInput, caller: AbortSignal, threadId?: string, report?: Parameters<NodeAgentRun>[3]): Promise<NodeAgentResult> {
        const id = input.nodeId;
        caller.throwIfAborted();
        projectSignal.throwIfAborted();
        update(id, definition, { active: true });
        const record = sessions.get(id)!;
        const signal = AbortSignal.any([record.signal, caller]);
        signal.throwIfAborted();
        const ticket = record.enqueue(signal);
        let started = false;
        let abort: (() => void) | undefined;
        let job: NodeAgentDelegation | undefined;
        try {
            if (ticket.queued) await ticket.wait();
            signal.throwIfAborted();
            return await new Promise<NodeAgentResult>((resolve, reject) => {
                abort = () => { if (!started) reject(signal.reason); };
                signal.addEventListener("abort", abort, { once: true });
                job = {
                    start(run) {
                        if (started || signal.aborted || sessions.get(id)?.delegation !== job) return;
                        started = true;
                        void run(input, signal, threadId, report).then(result => signal.aborted ? reject(signal.reason) : resolve(result), error => {
                            if (signal.aborted) reject(signal.reason);
                            else {
                                console.error("[plugins] node agent", definition.type, error);
                                resolve({ status: "failed", summary: `${definition.title} 子 Agent 执行未完成，请查看节点任务记录。` });
                            }
                        });
                    },
                    fail(summary) {
                        if (started) return;
                        started = true;
                        resolve({ status: "failed", summary });
                    },
                };
                publish(new Map(sessions).set(id, { ...sessions.get(id)!, delegation: job }));
            });
        } finally {
            if (abort) signal.removeEventListener("abort", abort);
            const current = sessions.get(id);
            if (current && job && current.delegation === job) publish(new Map(sessions).set(id, { ...current, delegation: undefined }));
            ticket.release();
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
        update, remove, delegate,
        subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        getSnapshot: () => sessions,
    };
}
