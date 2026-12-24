import type { AgentPart, AgentRound, AgentAttachment, AgentTextReference, RunTextAgentResult } from "@infinite-canvas/plugin-sdk";
import type { CadAgentResult } from "./task";

import type { CadToolTrace } from "./tool-trace";

type TurnImage = { name: string; storageKey: string };
export type Turn = { artifacts?: RunTextAgentResult["artifacts"]; id: string; prompt: string; mentionDraft?: string; delegated: boolean; images?: TurnImage[]; attachments?: AgentAttachment[]; textReferences?: AgentTextReference[]; round?: AgentRound; parts?: AgentPart[]; tools?: CadToolTrace[]; metrics?: Pick<RunTextAgentResult, "usage" | "outputTokensPerSecond">; result?: CadAgentResult; error?: string };
export type ThreadContext = { model: string; tokens?: number; summary?: string; throughTurnId?: string };
