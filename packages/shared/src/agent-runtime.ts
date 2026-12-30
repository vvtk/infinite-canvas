import { agentDocumentSchema } from "./agent-document.js";
import { z } from "zod";

export const agentPermissionSchema = z.enum(["ask", "auto", "full"]);
export type AgentPermissionMode = z.infer<typeof agentPermissionSchema>;

export const agentSettingsKey = "agent-engine-v2";

export const nativeGoalStatusSchema = z.enum(["active", "paused", "blocked", "usageLimited", "budgetLimited", "complete"]);
export type NativeGoalStatus = z.infer<typeof nativeGoalStatusSchema>;
export const codexInteractionSchema = z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("none") }),
    z.object({ mode: z.literal("plan") }),
    z.object({
        mode: z.literal("goal"), goal: z.string().trim().min(1).optional(), editingGoal: z.literal(true).optional(),
        waitingIds: z.array(z.string()).optional(),
        execution: z.enum(["native", "single"]).optional(),
        status: z.union([nativeGoalStatusSchema, z.enum(["interrupted", "waiting", "pending"])]).optional(),
    }),
]);
export type CodexSessionMode = z.infer<typeof codexInteractionSchema>;
export type CodexGoal = Extract<CodexSessionMode, { mode: "goal" }>;
export type CodexInteractionMode = CodexSessionMode["mode"];
export function proposalMode(interaction?: CodexSessionMode) {
    if (interaction?.mode === "plan") return "plan";
    if (interaction?.mode === "goal" && (interaction.editingGoal || !interaction.goal)) return "goal";
}
export const agentBindingSchema = z.discriminatedUnion("engineId", [
    z.object({ engineId: z.literal("system"), textModel: z.string().optional() }),
    z.object({ engineId: z.literal("codex"), interaction: codexInteractionSchema.optional(), effort: z.string().optional(), groupId: z.string(), model: z.string(), nativeThreadId: z.string().optional(), directoryId: z.string().optional() }),
]);
export type AgentSessionBinding = z.infer<typeof agentBindingSchema>;
export type CodexBinding = Extract<AgentSessionBinding, { engineId: "codex" }>;
export type AgentEngineId = AgentSessionBinding["engineId"];
const visionCount = z.number().int().nonnegative().safe();
const visionSource = z.enum(["upload", "history", "project", "document", "cad", "sketchup", "canvas", "supplement", "tool"]);
export type VisionSource = z.infer<typeof visionSource>;
// 仅工作台交给引擎的图片，不包含 Codex 原生线程、HTTP 包装或正文。
export const agentVisionSchema = z.object({
    scope: z.literal("workbench-image-input"), engine: z.enum(["system", "codex"]),
    sources: z.record(visionSource, visionCount), sentImages: visionCount,
    originalBytes: visionCount, copyBytes: visionCount, base64Bytes: visionCount, savedRatio: z.number().finite(),
    processed: visionCount, reused: visionCount, deduplicated: visionCount, failed: visionCount, tooLarge: z.boolean(),
}).strict();
export type AgentVisionReport = z.infer<typeof agentVisionSchema>;
export type AgentApproval = { id: string; title: string; detail: string; directory: string };
export type AgentMessagePhase = "commentary" | "final_answer" | "plan" | "goal";
export type QuestionRecord = { source?: string; entries: ({ hidden: true } | { question: string; options?: CodexQuestion["options"]; selected?: number; answer?: string })[] };
export type AgentRuntimeSource = "system-agent" | "codex-native";
export type AgentConfigSnapshot = {
    engine: AgentEngineId;
    model?: string;
    reasoningEffort?: string;
    configuredContextWindow?: number;
    autoCompact?: boolean;
    webSearch?: boolean;
    contextWindowSource: "system-agent-settings" | "codex-native" | "unavailable";
};
export type AgentTokenCounts = Partial<Record<"inputTokens" | "cachedInputTokens" | "outputTokens" | "reasoningOutputTokens" | "totalTokens", number>>;
export type AgentTokenSnapshot = {
    source: AgentRuntimeSource | "unavailable";
    currentTurn?: AgentTokenCounts;
    sessionTotal?: AgentTokenCounts;
    contextTokens?: number;
    contextWindow?: number;
    outputTokensPerSecond?: number;
};
export type AgentPlanSnapshot = {
    source: AgentRuntimeSource | "business";
    steps: { title: string; status: "pending" | "in_progress" | "completed" }[];
    explanation?: string;
};
export type AgentCompactionSnapshot = {
    source: AgentRuntimeSource;
    status: "running" | "completed" | "failed";
    startedAt?: number;
    completedAt?: number;
    message?: string;
};
export type AgentSearchSnapshot = AgentCompactionSnapshot & {
    action?: "search" | "openPage" | "findInPage" | "other";
    query?: string;
    resultCount?: number;
    urls?: string[];
};
export type AgentRuntimeSnapshot = {
    conversation?: AgentConversationInfo;
    config: AgentConfigSnapshot;
    usage: AgentTokenSnapshot;
    plan?: AgentPlanSnapshot;
    draft?: string;
    summary?: string;
    compaction?: AgentCompactionSnapshot;
    search?: AgentSearchSnapshot;
    retry?: "retrying" | "recovered";
    goal?: CodexGoal;
    status?: string;
    lastUpdatedAt: number;
};
export type AgentSnapshotEvent = {
    type: "snapshot";
    threadId: string;
    turnId: string;
    patch: Partial<Pick<AgentRuntimeSnapshot, "usage" | "plan" | "draft" | "summary" | "search" | "compaction" | "retry">>;
};
export type AgentEvent =
    | AgentSnapshotEvent
    | { type: "questions-answered"; record: QuestionRecord }
    | { type: "text-delta" | "reasoning-delta"; text: string; phase?: AgentMessagePhase }
    | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown }
    | { type: "tool-result"; toolCallId: string; toolName: string; output: unknown }
    | { type: "tool-error"; toolCallId: string; toolName: string; error: unknown }
    | { type: "start-step" }
    | { type: "finish-step"; proposal?: "plan" | "goal"; usage: { inputTokens?: number; outputTokens?: number; inputTokenDetails: { cacheReadTokens?: number }; outputTokenDetails: { reasoningTokens?: number } }; performance: { outputTokensPerSecond?: number; timeToFirstOutputMs?: number; responseTimeMs: number } }
    | { type: "approval"; approval: AgentApproval }
    | { type: "completed" | "interrupted" }
    | { type: "error"; message: string };
export const codexQuestionSchema = z.object({
    id: z.string(), header: z.string(), question: z.string(), isOther: z.boolean().optional(), isSecret: z.boolean().optional(),
    options: z.array(z.object({ label: z.string(), description: z.string() })).nullish(),
});
export type CodexQuestion = z.infer<typeof codexQuestionSchema>;
export const codexAnswersSchema = z.object({ answers: z.record(z.string(), z.object({ answers: z.array(z.string()) }).strict()) }).strict();
export type CodexAnswers = z.infer<typeof codexAnswersSchema>;

export type AgentTurnControlEvent = { type: "turn-control"; threadId: string; turnId: string; state: "started" | "completed" };
export const agentInputSchema = z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("text"), text: z.string() }),
    z.object({ type: z.literal("image"), url: z.string().startsWith("data:image/") }),
]));
export const steerSchema = z.object({
    documents: z.array(agentDocumentSchema).optional(),
    sessionId: z.string().min(1), groupId: z.string(), nativeThreadId: z.string().min(1),
    controlId: z.string().uuid(), expectedTurnId: z.string().min(1), messageId: z.string().uuid(), input: agentInputSchema.min(1),
});
export type AgentSteerInput = z.infer<typeof agentInputSchema>;
export type AgentSteerRequest = z.infer<typeof steerSchema>;
export type AgentSteerResult = "accepted" | "rejected" | "unconfirmed";
export const forkSchema = z.object({
    operationId: z.string().uuid(), targetSessionId: z.string().min(1), roundId: z.string().min(1), position: z.enum(["before", "after"]),
});
export type AgentFork = z.infer<typeof forkSchema>;
export type AgentBranchOrigin = {
    sourceSessionId: string; sourceTitle: string; sourceRoundId: string;
    position: AgentFork["position"]; kind: "native" | "record";
};
export type AgentDispatchOutcome = "completed" | "waiting" | "paused" | "rejected" | "skipped" | "stopped" | "failed" | "interrupted" | "unconfirmed";
export type AgentQueueSelection =
    | { engine: "system"; textModel: string; settings?: import("./model-execution.js").AgentModelSettings }
    | { engine: "codex"; groupId: string; model: string; effort?: string; mode?: "chat" | "plan" | "goal" };
export type NativeMcpState = "stopped" | "missing" | "connecting" | "running" | "error";
export type NativeMcpSnapshot = Record<"cad" | "sketchup", NativeMcpState>;
export const nativeFilePrompt = "纯咨询直接回答，不启动本机软件。操作时自动连接，已绑定只复用原副本。未绑定可调用 prepare_working_file：auto 优先复制当前文件，无文件时绘图建模新建，检查或修改已有文件传 existing=true 自动选取；明确从零用 blank，另选用 pick。创作前若先查询，用 auto 且 existing=false 准备。直接使用业务工具也会自动准备。普通错误检查并修正后继续；结果未确认只做独立步骤，不重复写入。取消和拒绝后不得重试。";
export type NativeFileSession = {
    pendingOrigin?: import("./autocad.js").CadOrigin;
    pendingFile?: "cad" | "sketchup";
    cad?: import("./autocad.js").CadDrawing;
    sketchup?: import("./sketchup.js").SketchupModel;
};
export function nativeFileMode(thread?: NativeFileSession): NativeFileSession["pendingFile"] {
    return thread?.cad ? "cad" : thread?.sketchup ? "sketchup" : thread?.pendingFile;
}
export type AgentQueueTarget = {
    surface: "create" | "canvas" | "node"; sessionId: string; projectId?: string; canvasId?: string; nodeId?: string; pluginId?: string; drawingId?: string;
    pendingFile?: NativeFileSession["pendingFile"];
};
export type AgentQueuedMessage<Draft = { text: string }> = {
    id: string; createdAt: number; updatedAt: number; target: AgentQueueTarget;
    draft: Draft; selection: AgentQueueSelection;
    state: "queued" | "dispatching" | "needsAttention" | "unconfirmed"; error?: string;
};
export type AgentConversationInfo = {
    count: number; paused: boolean; steer?: boolean; origin?: AgentBranchOrigin;
};
