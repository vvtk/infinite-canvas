import { z } from "zod";
import { defineCommand } from "./commands";

const input = z.object({ nodeId: z.string().min(1), prompt: z.string().trim().min(1), resume: z.boolean().optional() }).strict();
const nativeInput = input.extend({ source: z.enum(["auto", "blank", "pick"]).optional(), existing: z.boolean().optional() });
const output = z.object({
    nodeId: z.string(), summary: z.string(),
    status: z.enum(["answered", "draft", "downloaded", "saved", "paused", "save_failed", "failed"]),
    fileName: z.string().optional(),
}).strict();
export type NodeAgentInput = z.infer<typeof nativeInput>;
export type NodeAgentResult = Omit<z.infer<typeof output>, "nodeId"> & { artifacts?: import("@infinite-canvas/shared/agent-artifact").AgentArtifact[] };
export type NodeAgentRun = (input: NodeAgentInput, signal: AbortSignal, threadId?: string, report?: (parts: import("./agent-progress").AgentPart[]) => void) => Promise<NodeAgentResult>;
export type NodeAgentDelegation = { start(run: NodeAgentRun): void; fail(message: string): void };

export function defineNodeAgentCommand(id: string, native = false) {
    return defineCommand({ id, scope: "project", input: native ? nativeInput : input, output });
}

/** 一个编辑器共享一份图纸或模型。取消中间项不能让后项越过尚未完成的修改。 */
export function createNodeAgentQueue() {
    let tail: Promise<void> | undefined;
    return (signal: AbortSignal) => {
        const previous = tail;
        let release!: () => void;
        const done = new Promise<void>(resolve => { release = resolve; });
        const next = previous ? previous.then(() => done) : done;
        tail = next;
        void next.then(() => { if (tail === next) tail = undefined; });
        return {
            queued: !!previous,
            release,
            async wait() {
                signal.throwIfAborted();
                if (!previous) return;
                let cancel!: () => void;
                try {
                    await Promise.race([previous, new Promise<never>((_, reject) => {
                        cancel = () => reject(signal.reason);
                        signal.addEventListener("abort", cancel, { once: true });
                    })]);
                } finally { signal.removeEventListener("abort", cancel); }
                signal.throwIfAborted();
            },
        };
    };
}
