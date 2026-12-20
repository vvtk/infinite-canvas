import type { AgentRuntimeSnapshot, AgentTokenSnapshot, CodexSessionMode } from "@infinite-canvas/shared/agent-runtime";
import type { AgentModelSettings } from "@infinite-canvas/shared/model-execution";

/**
 * 单次模型请求返回的 Token 用量；未提供的字段保持未知。
 */
export type AgentTokenUsage = {
    /**
     * 输入总量，包含缓存命中。
     */
    inputTokens?: number;
    /**
     * 输出总量，包含思考。
     */
    outputTokens?: number;
    /**
     * 输出中的思考用量。
     */
    reasoningTokens?: number;
    /**
     * 输入中命中缓存的用量。
     */
    cacheReadTokens?: number;
};

/**
 * 累计已返回的请求用量；任一请求缺少某字段时，不将部分统计当成完整总量。
 */
export function getAgentUsage(usages: AgentTokenUsage[]) {
    const totals = Object.fromEntries((["inputTokens", "outputTokens", "reasoningTokens", "cacheReadTokens"] as const).map((key) => [
        key,
        usages.length && usages.every((usage) => usage[key] !== undefined) ? usages.reduce((sum, usage) => sum + usage[key]!, 0) : undefined,
    ])) as AgentTokenUsage;
    const cacheHitRate = totals.inputTokens !== undefined && totals.inputTokens > 0 && totals.cacheReadTokens !== undefined
        ? totals.cacheReadTokens / totals.inputTokens * 100
        : undefined;
    return { ...totals, cacheHitRate };
}

export function systemCounts(usage: AgentTokenUsage) {
    const { inputTokens, outputTokens, cacheReadTokens, reasoningTokens } = usage;
    return { inputTokens, outputTokens, cachedInputTokens: cacheReadTokens, reasoningOutputTokens: reasoningTokens,
        totalTokens: inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined };
}

/** The history accumulator is only authoritative for system Agent sessions. */
export function agentDisplaySnapshot(saved: AgentRuntimeSnapshot | undefined, options: {
    native: boolean; model?: string; effort?: string; settings?: AgentModelSettings;
    goal?: CodexSessionMode; status?: string; running?: boolean;
    usage?: AgentTokenUsage; current?: AgentTokenUsage; contextTokens?: number; speed?: number;
}): AgentRuntimeSnapshot {
    const { native, model, effort, status, running } = options;
    const engine = native ? "codex" : "system";
    const last = saved?.config.engine === engine ? saved : undefined;
    const settings = native ? undefined : options.settings;
    const active = running && last;
    const window = native ? (active || last?.config.model === model ? last?.usage.contextWindow : undefined)
        : active ? active.config.configuredContextWindow : settings?.contextWindow;
    const goal = native && options.goal?.mode === "goal" && options.goal.goal ? options.goal : undefined;
    const usage: AgentTokenSnapshot = native ? { source: "codex-native", ...last?.usage, contextWindow: window } : {
        source: "system-agent", contextTokens: last ? last.usage.contextTokens : options.contextTokens, contextWindow: window,
        sessionTotal: options.usage && systemCounts(options.usage), currentTurn: last?.usage.currentTurn ?? (!running && options.current ? systemCounts(options.current) : undefined),
        outputTokensPerSecond: last ? last.usage.outputTokensPerSecond : options.speed,
    };
    const result: AgentRuntimeSnapshot = {
        ...last, usage, lastUpdatedAt: last?.lastUpdatedAt ?? 0,
        config: active ? { ...active.config, reasoningEffort: active.config.reasoningEffort ?? (native ? effort : settings?.reasoningEffort) }
            : { engine, model, reasoningEffort: native ? effort : settings?.reasoningEffort,
            configuredContextWindow: settings?.contextWindow, autoCompact: settings?.autoCompact, webSearch: settings?.webSearch,
            contextWindowSource: window ? native ? "codex-native" : "system-agent-settings" : "unavailable" },
        goal: goal?.status === "active" && !running ? { ...goal, status: "interrupted" } : goal,
        status: status === "失败" && last?.status ? last.status : status ?? "未运行",
    };
    if (status === "运行中") result.status = agentActivity(result) ?? status;
    return result;
}

export function agentActivity(snapshot?: AgentRuntimeSnapshot) {
    if (!snapshot || ["等待回答", "等待审批", "待确认", "排队中", "已停止", "失败", "已完成"].includes(snapshot.status ?? "")) return;
    if (snapshot.retry === "retrying") return "Codex 正在重试";
    if (snapshot.compaction?.status === "running") return "正在压缩上下文";
    if (snapshot.search?.status === "running") return "正在搜索网页";
}

export function withConversation(snapshot: AgentRuntimeSnapshot, queue?: import("./types").AgentQueueControls, origin?: import("@infinite-canvas/shared/agent-runtime").AgentBranchOrigin): AgentRuntimeSnapshot {
    if (!queue) return snapshot;
    return { ...snapshot, conversation: { count: queue.items.length, paused: queue.paused || !!queue.editing, steer: !!queue.steer, origin } };
}
