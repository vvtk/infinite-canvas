import type { AgentPart, AgentRound, AgentAttachment, AgentTextReference, RunTextAgentResult } from "@infinite-canvas/plugin-sdk";

export type SketchupTurnAttachment = Omit<AgentAttachment, "id" | "source"> & Partial<Pick<AgentAttachment, "id" | "source">>;
export type SketchupTurn = { artifacts?: RunTextAgentResult["artifacts"];
    id: string;
    prompt: string; mentionDraft?: string;
    images?: Array<{ name: string; storageKey: string }>;
    attachments?: SketchupTurnAttachment[];
    textReferences?: AgentTextReference[];
    round?: AgentRound;
    parts?: AgentPart[];
    metrics?: Pick<RunTextAgentResult, "usage" | "outputTokensPerSecond">;
    result?: { summary: string };
    error?: string;
    retryable?: boolean;
};
export type SketchupThreadContext = { model: string; tokens?: number; summary?: string; throughTurnId?: string };
