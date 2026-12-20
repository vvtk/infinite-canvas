import type { AgentRound } from "@infinite-canvas/plugin-sdk";
import type { AgentMessagePhase } from "@infinite-canvas/shared/agent-runtime";

type Item = { artifacts?: import("@infinite-canvas/shared/agent-artifact").AgentArtifact[]; id: string; role: string; text?: string; phase?: AgentMessagePhase; round?: AgentRound };
export type AgentRow<T> = { item: T; artifacts?: Item["artifacts"]; process?: { round: AgentRound; running: boolean; items: T[]; receipt?: T } };

/** 新轮次的元数据挂在提交项上，消息本身仍是唯一的时间线，旧历史和非对话记录原样展示。 */
export function agentRows<T extends Item>(items: T[], busy: boolean, keep: (item: T) => boolean = () => false) {
    const rows: AgentRow<T>[] = [];
    for (let index = 0; index < items.length;) {
        const item = items[index++];
        const { round } = item;
        rows.push({ item });
        if (!round) continue;
        const start = index;
        while (index < items.length && !items[index].round && items[index].role !== "user") index++;
        const running = busy && index === items.length && !round.endedAt;
        const body = items.slice(start, index);
        const last = body.findLast(entry => entry.role === "tool" || entry.role === "assistant" && entry.phase !== "commentary" && entry.text?.trim());
        const process: T[] = [], visible: T[] = [];
        for (const entry of body) {
            const answer = entry === last && entry.role === "assistant";
            if (answer || entry.phase === "plan" || entry.phase === "goal" || keep(entry) || entry.role !== "assistant" && entry.role !== "tool") visible.push(entry);
            else if (entry.role === "tool" || entry.text?.trim()) process.push(entry);
        }
        if (process.length) {
            const receipt = round.outcome === "done" && last?.role === "tool" && !keep(last) ? last : undefined;
            rows.push({ item: process[0], process: { round, running, items: process, receipt } });
        }
        for (const entry of visible) rows.push({ item: entry });
        if (item.artifacts?.length) rows.push({ item: body.at(-1) ?? item, artifacts: item.artifacts });
    }
    return rows;
}
