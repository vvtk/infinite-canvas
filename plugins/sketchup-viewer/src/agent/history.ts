import type { AgentAttachment, AgentTextReference, RunTextAgentResult } from "@infinite-canvas/plugin-sdk";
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
