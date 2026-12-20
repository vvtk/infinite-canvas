import { useMemo } from "react";
import { agentDisplaySnapshot, getAgentUsage, type AgentTokenUsage } from "@infinite-canvas/plugin-sdk";
import type { CodexBinding } from "@infinite-canvas/shared/agent-runtime";
import { getTextAgentSettings, modelOptionLabel, type AiConfig } from "@workbench/stores/use-config-store";
import { useAgentRuns } from "@workbench/stores/use-agent-runs";

type Entry = { role: string; usage?: AgentTokenUsage; outputTokensPerSecond?: number; status?: string };

export function useChatSnapshot(key: string, config: AiConfig, model: string, native?: CodexBinding, items?: Entry[], contextTokens?: number) {
    const entry = useAgentRuns(s => s.snapshots[key]);
    const saved = entry?.nativeThreadId === native?.nativeThreadId ? entry?.value : undefined;
    const status = useAgentRuns(s => s.statuses[key]);
    const running = useAgentRuns(s => !!s.runs[key]);
    const goal = useAgentRuns(s => s.live[key]?.goal);
    const history = useMemo(() => {
        if (!items) return {};
        const last = items.findLastIndex(item => item.role === "user");
        const waiting = items.slice(last).some(item => item.role === "tool" && item.status === "waiting");
        if (native) return { waiting };
        const totals = (entries: Entry[]) => getAgentUsage(entries.flatMap(item => item.usage ? [item.usage] : []));
        return { usage: totals(items), current: totals(items.slice(last)), speed: items.findLast(item => item.usage)?.outputTokensPerSecond, waiting };
    }, [items, !!native]);
    return agentDisplaySnapshot(saved, { ...history, native: !!native, model: native ? native.model : modelOptionLabel(config, model),
        settings: native ? undefined : getTextAgentSettings(config, model), effort: native?.effort, contextTokens,
        status: !running && history.waiting ? "待确认" : status, running, goal: goal ?? native?.interaction });
}
