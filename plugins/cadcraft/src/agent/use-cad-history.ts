import type { AgentAttachment, AgentTextReference, RunTextAgentResult } from "@infinite-canvas/plugin-sdk";
import type { CadAgentResult } from "./task";

import type { CadToolTrace } from "./tool-trace";
import type { CadTurnPart } from "./turn-parts";

type TurnImage = { name: string; storageKey: string };
export type Turn = { id: string; prompt: string; delegated: boolean; images?: TurnImage[]; attachments?: AgentAttachment[]; textReferences?: AgentTextReference[]; parts?: CadTurnPart[]; tools?: CadToolTrace[]; metrics?: Pick<RunTextAgentResult, "usage" | "outputTokensPerSecond">; result?: CadAgentResult; error?: string };
export type ThreadContext = { model: string; tokens?: number; summary?: string; throughTurnId?: string };
