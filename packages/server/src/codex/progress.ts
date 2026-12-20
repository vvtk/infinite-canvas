import type { AgentSnapshotEvent, AgentTokenCounts, AgentTokenSnapshot } from "@infinite-canvas/shared/agent-runtime";

function counts(raw: AgentTokenCounts | undefined, previous?: AgentTokenCounts) {
    const next = { ...previous };
    for (const key of ["inputTokens", "outputTokens", "cachedInputTokens", "reasoningOutputTokens", "totalTokens"] as const) {
        const value = raw?.[key];
        if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) next[key] = value;
    }
    return Object.keys(next).length ? next : undefined;
}

// A turn owns its item IDs. Only cumulative usage and the context window survive a boundary.
export function nativeProgress(send: (patch: AgentSnapshotEvent["patch"]) => void, previous?: AgentTokenSnapshot, secret?: string) {
    let usage: AgentTokenSnapshot = { source: "codex-native", sessionTotal: previous?.sessionTotal, contextWindow: previous?.contextWindow };
    const closed = new Set<string>();
    const started = new Set<string>();
    let searchId: string | undefined, compactId: string | undefined, draftId: string | undefined;
    let searchStart: number | undefined, compactStart: number | undefined;
    let draft = "", lastPlan = "", retrying = false, compacted = false;
    // Only the public summary is displayable. Never forward reasoning.content or textDelta.
    const summaries = new Map<string, string[]>();
    function updateSummary(id: string, parts: string[]) {
        if (summaries.get(id)?.join("\n") === parts.join("\n")) return;
        summaries.set(id, parts);
        send({ summary: [...summaries.values()].flat().filter(Boolean).join("\n\n") });
    }
    let measuredDuringCompaction = false;
    let firstOutput: number | undefined, lastOutput: number | undefined;
    function finishCompaction(completedAt: number) {
        compacted = true;
        // Do not report pre-compaction occupancy while waiting for the CLI's next measurement.
        if (!measuredDuringCompaction) usage = { ...usage, contextTokens: undefined };
        send({ usage, compaction: { source: "codex-native", status: "completed", startedAt: compactStart, completedAt } });
    }
    return {
        get usage() { return usage; },
        receive(method: string, p: any) {
            if (method === "error" && p.willRetry) {
                if (!retrying) send({ retry: "retrying" });
                firstOutput = lastOutput = undefined;
                retrying = true;
                return;
            }
            if (retrying && (method === "item/started" || method === "item/completed" || method === "item/agentMessage/delta" ||
                method === "item/reasoning/summaryTextDelta" || method === "item/plan/delta" || method === "turn/plan/updated" ||
                method === "turn/completed" && p.turn.status === "completed")) {
                retrying = false;
                send({ retry: "recovered" });
            }
            if ((method === "item/agentMessage/delta" || method === "item/plan/delta") && p.delta && !closed.has(p.itemId)) {
                lastOutput = performance.now();
                firstOutput ??= lastOutput;
            }
            if (method === "thread/tokenUsage/updated" && p.tokenUsage) {
                const { last, total, modelContextWindow } = p.tokenUsage;
                const currentTurn = counts(last, usage.currentTurn);
                const measured = Number.isSafeInteger(last?.totalTokens) && last.totalTokens >= 0;
                if (measured && compactId && !compacted) measuredDuringCompaction = true;
                const next = { ...usage, currentTurn, sessionTotal: counts(total, usage.sessionTotal),
                    contextTokens: measured ? last.totalTokens : usage.contextTokens,
                    contextWindow: Number.isSafeInteger(modelContextWindow) && modelContextWindow > 0 ? modelContextWindow : usage.contextWindow };
                if (JSON.stringify(usage) !== JSON.stringify(next)) {
                    // Time the same request as `last`, before client-side saves or user confirmations can delay delivery.
                    if (last) {
                        const duration = firstOutput !== undefined && lastOutput !== undefined ? lastOutput - firstOutput : 0;
                        next.outputTokensPerSecond = duration > 0 && Number.isSafeInteger(last.outputTokens) && last.outputTokens > 0
                            ? last.outputTokens * 1000 / duration : undefined;
                        firstOutput = lastOutput = undefined;
                    }
                    usage = next;
                    send({ usage });
                }
            } else if (method === "item/reasoning/summaryTextDelta" && !closed.has(p.itemId)) {
                const parts = [...(summaries.get(p.itemId) ?? [])];
                const index = p.summaryIndex ?? 0;
                parts[index] = (parts[index] ?? "") + p.delta;
                updateSummary(p.itemId, parts);
            } else if (method === "turn/plan/updated" && Array.isArray(p.plan)) {
                const steps = p.plan.map(({ step, status }: { step: string; status: string }) => ({ title: step,
                    status: status === "inProgress" ? "in_progress" : status === "completed" ? "completed" : "pending" }));
                const key = JSON.stringify([steps, p.explanation]);
                if (lastPlan !== key) send({ plan: { source: "codex-native", steps, explanation: p.explanation ?? undefined } });
                lastPlan = key;
            } else if (method === "item/plan/delta" && !closed.has(p.itemId)) {
                if (draftId !== p.itemId) draft = "";
                draftId = p.itemId;
                draft += p.delta;
                send({ draft });
            } else if (method === "thread/compacted") {
                if (!compacted) finishCompaction(Date.now());
            } else if (method === "item/started" || method === "item/completed") {
                const item = p.item;
                const running = method === "item/started";
                if (closed.has(item.id) || running && started.has(item.id)) return false;
                (running ? started : closed).add(item.id);
                const now = Date.now();
                const status = running ? "running" : item.status === "failed" || item.error ? "failed" : "completed";
                const error = typeof item.error === "string" ? item.error : item.error?.message;
                const message = status === "failed" && typeof error === "string" ? secret ? error.replaceAll(secret, "***") : error : undefined;
                const activity = { source: "codex-native", status, message, completedAt: running ? undefined : now } as const;
                if (item.type === "reasoning" && !running && Array.isArray(item.summary) && item.summary.length) {
                    updateSummary(item.id, item.summary);
                } else if (item.type === "plan" && !running) {
                    if (draftId && draftId !== item.id) return false;
                    draftId = undefined;
                    send({ draft: "" });
                } else if (item.type === "contextCompaction") {
                    if (!running && (compacted || compactId && compactId !== item.id)) return;
                    if (running) { compactId = item.id; compactStart = now; measuredDuringCompaction = false; }
                    if (status === "completed") return finishCompaction(now);
                    compacted = !running;
                    send({ compaction: { ...activity, startedAt: compactStart } });
                } else if (item.type === "webSearch") {
                    if (!running && searchId && item.id !== searchId && (!closed.has(searchId) || started.has(item.id))) return;
                    if (running || searchId !== item.id) searchStart = running ? now : undefined;
                    searchId = item.id;
                    const action = item.action;
                    const results = Array.isArray(item.results) ? item.results : undefined;
                    const urls = [action?.url, ...(results ?? []).map((r: any) => r?.url)].filter((url): url is string =>
                        typeof url === "string" && /^https?:\/\//i.test(url) && URL.canParse(url) && !new URL(url).username && !new URL(url).password);
                    send({ search: { ...activity, startedAt: searchStart, action: action?.type, query: item.query || action?.query || action?.pattern,
                        resultCount: results?.length, urls: [...new Set(urls)] } });
                }
            }
        },
    };
}
