import type { AgentMessagePhase, QuestionRecord } from "@infinite-canvas/shared/agent-runtime";

export type AgentRound = {
    messageEnd?: number;
    selection?: { engine: "system"; model: string } | { engine: "codex"; model: string; effort?: string; mode?: "plan" | "goal" };
    recordOnly?: boolean; roundId?: string; lastItemId?: string; supplements?: { documents?: import("@infinite-canvas/shared/agent-document").AgentDocument[]; id: string; text: string; unconfirmed?: boolean }[]; questions?: QuestionRecord[]; startedAt: number; endedAt?: number; outcome?: "done" | "failed" | "stopped" | "paused" };
export type AgentProgress =
    | { type: "step" }
    | { type: "text"; text: string; phase?: AgentMessagePhase }
    | { type: "tool"; id: string; name: string; status: "running" | "done" | "failed" };
export type AgentOperation = {
    id: number; name: string; label?: string; status: "running" | "done" | "failed" | "stopped";
    input: Record<string, unknown>; output?: Record<string, unknown>;
};
export type AgentPart = { kind: "text"; text: string; phase?: AgentMessagePhase } | { kind: "tool"; call: AgentOperation };
export const nativeLabels: Record<string, string> = {
    artifact_create: "创建文件", artifact_register: "登记文件", artifact_list: "查看交付文件", artifact_export: "转换文件", artifact_package: "打包文件",
    codex_command: "执行命令", codex_files: "修改工作文件", codex_approval: "权限审批", web_search: "联网搜索",
};

/** 业务工具由插件提供裁剪后的回执，宿主操作另用负数 ID，避免同轮重复。 */
export function createAgentParts(labels: Record<string, string>) {
    const parts: AgentPart[] = [];
    const tools = new Map<number, number>();
    const nativeIds = new Map<string, number>();
    let newStep = true;
    function onTool(call: AgentOperation) {
        const index = tools.get(call.id) ?? parts.length;
        tools.set(call.id, index);
        parts[index] = { kind: "tool", call: { ...call, label: labels[call.name] ?? nativeLabels[call.name] ?? "执行操作" } };
    }
    function onProgress(event: AgentProgress) {
        if (event.type === "step") { newStep = true; return; }
        if (event.type === "tool") {
            if (Object.hasOwn(labels, event.name)) return;
            const id = nativeIds.get(event.id) ?? -(nativeIds.size + 1);
            nativeIds.set(event.id, id);
            onTool({ id, name: event.name, input: {}, status: event.status });
            return;
        }
        const tail = parts.at(-1);
        if (!newStep && tail?.kind === "text" && tail.phase === event.phase) parts[parts.length - 1] = { ...tail, text: tail.text + event.text };
        else parts.push({ kind: "text", text: event.text, phase: event.phase });
        newStep = false;
    }
    return {
        onTool, onProgress,
        finish(finalText: string) {
            const tail = parts.at(-1);
            if (tail?.kind === "text" && tail.phase !== "commentary" && tail.text.trim() === finalText.trim()) parts.pop();
        },
        snapshot(unfinished?: "stopped" | "failed"): AgentPart[] {
            return parts.map(part => unfinished && part.kind === "tool" && part.call.status === "running"
                ? { kind: "tool", call: { ...part.call, status: unfinished } } : part);
        },
    };
}

/** 同一份过程快照同时驱动节点、编辑器和发起委派的操作行。 */
export function createNodeAgentProgress(labels: Record<string, string>, signal: AbortSignal, startedAt: number,
    show: (parts: AgentPart[]) => void, report?: (parts: AgentPart[]) => void) {
    const trace = createAgentParts(labels);
    let ended = false;
    function publish() {
        const parts = trace.snapshot(signal.aborted ? "stopped" : undefined);
        show(parts);
        // 子任务单独停止时，主对话还在运行，也需要收到最后一次停止快照。
        report?.(parts);
    }
    signal.addEventListener("abort", publish, { once: true });
    function dispose() {
        ended = true;
        signal.removeEventListener("abort", publish);
    }
    return {
        onProgress(event: AgentProgress) {
            if (ended || signal.aborted) return;
            trace.onProgress(event);
            if (event.type !== "step") publish();
        },
        onTool(call: AgentOperation) {
            if (ended || signal.aborted) return;
            trace.onTool(call);
            publish();
        },
        finish(outcome: NonNullable<AgentRound["outcome"]>, finalText = "") {
            dispose();
            trace.finish(finalText);
            const parts = trace.snapshot(outcome === "stopped" ? "stopped" : "failed");
            if (!signal.aborted) report?.(parts);
            return { round: { startedAt, endedAt: Date.now(), outcome }, parts };
        },
        dispose,
    };
}

export function nodeProgress(status: string, parts: AgentPart[] = [], step?: string) {
    const active = parts.findLast(part => part.kind === "tool" && part.call.status === "running");
    if (parts.some(part => part.kind === "tool" && part.call.name === "codex_approval" && part.call.status === "running")) return "等待审批";
    if (/排队|保存|交付|加载|等待|压缩|重试导入/.test(status)) return status;
    if (!parts.length && status.startsWith("正在读取")) return status;
    if (active?.kind === "tool") return `正在${active.call.label ?? "执行操作"}…`;
    const tail = parts.at(-1);
    const text = tail?.kind === "text" && tail.phase !== "final_answer" ? tail.text.trim().split("\n").at(-1) : "";
    return step || text || "生成中";
}

export function elapsedTime(ms: number) {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    return (seconds >= 60 ? `${Math.floor(seconds / 60)}分` : "") + `${seconds % 60}秒`;
}
