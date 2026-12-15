import { z } from "zod";
import { defineCommand } from "./commands";

const input = z.object({ nodeId: z.string().min(1), prompt: z.string().trim().min(1), resume: z.boolean().optional() }).strict();
const output = z.object({
    nodeId: z.string(), summary: z.string(),
    status: z.enum(["answered", "draft", "downloaded", "saved", "paused", "save_failed", "failed"]),
    fileName: z.string().optional(),
}).strict();
export type NodeAgentInput = z.infer<typeof input>;
export type NodeAgentResult = Omit<z.infer<typeof output>, "nodeId">;
export type NodeAgentRun = (input: NodeAgentInput, signal: AbortSignal) => Promise<NodeAgentResult>;
export type NodeAgentDelegation = { start(run: NodeAgentRun): void; fail(message: string): void };

export function defineNodeAgentCommand(id: string) {
    return defineCommand({ id, scope: "project", input, output });
}
