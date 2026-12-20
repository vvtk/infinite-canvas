import { GitFork, ListOrdered, Brain, CircleGauge, Cpu, Folder, History, Minimize2, ListChecks, Target, Plug, Plus, Settings2 } from "lucide-react";
import { toast } from "sonner";
import type { AgentCommandControls } from "@infinite-canvas/plugin-sdk";
import type { ReasoningEffort } from "@infinite-canvas/shared/model-execution";
import { generationLevelLabels } from "@workbench/constant/labels";
import { useCreativeProjects } from "@workbench/stores/use-creative-project-store";
import { getTextAgentSettings, modelOptionLabel, selectableModelsByCapability, setTextAgentSettings, useConfigStore, type AiConfig } from "@workbench/stores/use-config-store";
import type { CreateAgentThread } from "@workbench/services/create/agent-logs";
import type { SlashItem } from "./slash-menu";

export function modelControls(config: AiConfig, model: string, disabled: boolean, change?: (value: string) => void,
    native?: { models: string[]; effort?: ReasoningEffort; update?: (value: ReasoningEffort) => void }): AgentCommandControls {
    const settings = native ? undefined : getTextAgentSettings(config, model);
    return {
        model: native ? model : modelOptionLabel(config, model),
        models: !disabled && change ? (native?.models ?? selectableModelsByCapability(config, "text")).map(value => ({
            value, label: native ? value : modelOptionLabel(config, value), checked: value === model, choose: () => change(value),
        })) : undefined,
        effort: native?.effort ?? settings?.reasoningEffort ?? "auto", gemini: settings?.gemini,
        setEffort: disabled ? undefined : native ? native.update : settings ? reasoningEffort => {
            void setTextAgentSettings(model, { reasoningEffort }).catch(() => toast.error("思考强度未保存，请重试。"));
        } : undefined,
    };
}

export type RecentConversations = {
    threads?: Pick<CreateAgentThread, "id" | "title" | "updatedAt">[];
    activeId?: string;
    failed?: boolean;
    load?: () => void;
    choose(id: string): void;
};

export function agentCommands(c: AgentCommandControls & { recent?: RecentConversations; project?: { id?: string; choose(id: string): void }; mcp?: () => void }, parent?: string) {
    const items: SlashItem[] = [];
    const next = c.queue?.next;
    if (next) {
        const config = useConfigStore.getState().config;
        const choices = modelControls(config, next.model, false, model => next.choose({ model }), next.models ? { models: next.models } : undefined);
        c = { ...c, ...choices, effort: next.effort, setEffort: effort => next.choose({ effort }) };
    }
    const settings = (agentTab: "agent" | "mcp") => useConfigStore.getState().openConfigDialog(false, { tab: "builtin:external-agent", agentTab });
    if (c.create) items.push({ id: "new", label: "新建对话", detail: "开始一个新的对话", icon: Plus, run: c.create });
    const recent = c.recent;
    if (recent || c.history) {
        const history: SlashItem = { id: "history", label: "历史记录", detail: "查看之前的对话", icon: History, run: c.history };
        if (recent) {
            history.onOpen = recent.load;
            history.emptyText = recent.failed ? "历史记录加载失败" : recent.threads ? "暂无历史记录" : "加载中…";
            const threads = parent === "history" && !recent.failed && recent.threads ? [...recent.threads] : [];
            history.children = threads.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 20).map(thread => ({
                id: thread.id, label: thread.title || "新对话", icon: History, checked: thread.id === recent.activeId,
                run: () => recent.choose(thread.id),
            }));
        }
        items.push(history);
    }
    const control = c.codexMode;
    if (control) {
        const current = control.interaction;
        const hasGoal = current?.mode === "goal" && current.goal;
        if (!hasGoal) items.push({ id: "plan", label: "计划", detail: "让 Codex 先制定执行计划", icon: ListChecks, checked: (next?.mode ?? current?.mode) === "plan", forward: true,
                run: () => next ? next.choose({ mode: next.mode === "plan" ? "chat" : "plan" }) : control.choose({ mode: "plan" }) });
        items.push(
            { id: "goal", label: "目标", detail: hasGoal ? "查看和管理当前目标" : "设置当前 Codex 目标", icon: Target, checked: !!hasGoal || (next?.mode ?? current?.mode) === "goal", forward: true,
                run: () => hasGoal ? control.openGoal?.() : next ? next.choose({ mode: next.mode === "goal" ? "chat" : "goal" }) : control.choose({ mode: "goal", editingGoal: true }) },
        );
    }
    items.push({ id: "mcp", label: "MCP", detail: "查看外部 MCP 连接", icon: Plug, children: [
        { id: "connection", label: "外部 MCP 连接", icon: Plug, run: c.mcp ?? (() => settings("mcp")) },
    ] });
    if (c.models?.length) items.push({ id: "model", label: next ? "排队消息模型" : "模型", detail: c.model, icon: Cpu,
        children: c.models.map(m => ({ id: m.value, label: m.label, checked: m.checked, run: m.choose, icon: Cpu })) });
    if (c.project) {
        const projects = useCreativeProjects.getState().projects.filter(p => !p.archived);
        items.push({ id: "project", label: "项目", detail: projects.find(p => p.id === c.project?.id)?.name || "选择创作项目", icon: Folder,
            children: [...projects, { id: "", name: "不在项目中工作" }].map(p => ({ id: p.id, label: p.name, icon: Folder, checked: p.id === (c.project?.id || ""), run: () => c.project?.choose(p.id) })) });
    }
    if (c.setEffort) items.push({ id: "reasoning", label: next ? "排队消息思考强度" : "思考强度", detail: generationLevelLabels[c.effort ?? "auto"], icon: Brain,
        children: (["auto", "low", "medium", "high", "xhigh"] as const).filter(value => !c.gemini || value !== "xhigh").map(value => ({
            id: value, label: generationLevelLabels[value], checked: value === c.effort, icon: Brain, run: () => c.setEffort?.(value),
        })) });
    if (c.queue) items.push({ id: "queue", label: "消息队列", detail: "查看当前会话的待发送消息", icon: ListOrdered,
        run: () => { if (c.queue?.items.length) c.queue.expand(true); else toast.info("当前没有待发送消息。"); } });
    if (c.fork) items.push({ id: "fork", label: "新建分支", detail: "从最近完成的回合创建 Codex 原生分支", icon: GitFork, run: c.fork });
    if (c.openStatus) items.push({ id: "status", label: "状态", detail: "查看当前会话配置与运行信息", icon: CircleGauge, run: c.openStatus });
    if (c.compact) items.push({ id: "compact", label: "压缩上下文", detail: "压缩当前对话记录", icon: Minimize2, run: c.compact });
    items.push({ id: "settings", label: "Agent 设置", detail: "打开 Agent 配置", icon: Settings2, run: () => settings("agent") });
    return items;
}
