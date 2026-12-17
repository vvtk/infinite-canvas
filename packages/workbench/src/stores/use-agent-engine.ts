import { create } from "zustand";
import type { AgentEngineId, AgentSessionBinding, CodexBinding } from "@infinite-canvas/shared/agent-runtime";
import { accountChannelPrefix } from "@infinite-canvas/shared/models";
import { storage } from "@workbench/services/storage/runtime";
import { localRequest, streamAgent } from "@workbench/services/agent/local";
import { channelWrites, normalizeModelOptionValue, useConfigStore } from "./use-config-store";

type Status = {
    installed: boolean; supported: boolean; version: string; platform: string; runtime: string;
    fallback: string; parent: string; running: number;
    cloud?: { groupId: string; models?: string[]; model?: string; ready: boolean };
};
type Settings = {
    engine: AgentEngineId; group?: string; model?: string; effort: string;
    source: "cdn" | "official"; pending?: boolean;
};
type State = { settings: Settings; status?: Status; error?: string; ready?: string };
export const useAgentEngine = create<State>(() => ({ settings: { engine: "system", effort: "auto", source: "cdn" } }));
export const useInstallProgress = create<string>(() => "");
const key = "agent-engine-v2";
export function setEngineOptions(patch: Partial<Settings>) {
    const settings = { ...useAgentEngine.getState().settings, ...patch };
    useAgentEngine.setState({ settings });
    return (storage.workspacePreferences ?? storage.preferences).setItem(key, settings);
}
export function codexOptions({ status, settings }: State, channels = useConfigStore.getState().config.channels) {
    const cloud = status?.cloud;
    const groups = channels.flatMap(channel => channel.groups.filter(group => !group.id.startsWith(accountChannelPrefix)).map(group => ({
        id: group.id, label: `${channel.name} · ${group.name}`, ready: !!channel.baseUrl && !!(group.hasApiKey || group.apiKey),
        models: group.models.filter(m => m.capability === "text").map(m => m.name),
    })));
    if (window.canvasDesktop) groups.unshift({ id: "cloud", label: "LLMRoam · 账号授权", ready: !!cloud?.ready, models: cloud?.models ?? [] });
    const selected = settings.group ? groups.find(g => g.id === settings.group) : window.canvasDesktop ? groups[0] : groups.find(g => g.ready && g.models.length) ?? groups[0];
    const model = settings.model || (selected?.id === "cloud" ? cloud?.model : selected?.models[0]);
    const groupId = selected?.id === "cloud" ? cloud?.groupId : selected?.id;
    const reason = storage.kind !== "server" ? "需要桌面端或 CLI 本地服务" : !status ? "正在读取安装状态" : !status.supported ? "当前平台暂不支持" : !status.installed ? "未安装"
        : !selected ? "请先配置私人渠道" : !selected.ready ? selected.id === "cloud" ? "请登录并授权账号" : "请配置渠道地址和 API Key"
        : !model || !selected.models.includes(model) ? selected.id === "cloud" ? "请管理员配置允许使用的 Codex 模型和默认模型" : "请选择支持 Responses、流式输出和工具调用的文本模型" : "";
    const binding: CodexBinding = { engineId: "codex", groupId: groupId ?? "", model: model ?? "", effort: settings.effort };
    return { groups, selected, reason, binding };
}
export function bindingFor(thread?: { binding?: AgentSessionBinding } | null, model?: string): AgentSessionBinding {
    if (thread?.binding && (thread.binding.engineId !== "system" || thread.binding.textModel)) return thread.binding;
    const state = useAgentEngine.getState();
    if (!thread && state.settings.engine !== "system") return codexOptions(state).binding;
    const { config } = useConfigStore.getState();
    const textModel = normalizeModelOptionValue(model || config.textModel, config.channels);
    return { engineId: "system", textModel: textModel || undefined };
}
export function sessionModel(binding: AgentSessionBinding, fallback: string) {
    return "textModel" in binding && binding.textModel || fallback;
}
let revision = 0;
export async function refreshEngine() {
    if (storage.kind !== "server") return;
    const request = ++revision;
    try {
        await channelWrites.flush();
        if (request !== revision) return;
        const status: Status = await (await localRequest("status")).json();
        if (request !== revision) return;
        useAgentEngine.setState({ status, error: undefined, ready: undefined });
        const { binding, reason } = codexOptions(useAgentEngine.getState());
        if (reason) return;
        await streamAgent("run", { mode: "check", binding }, () => {});
        if (request !== revision) return;
        useAgentEngine.setState({ ready: JSON.stringify(binding) });
        if (useAgentEngine.getState().settings.pending) await setEngineOptions({ engine: "codex", pending: false });
    } catch (error) {
        if (request === revision) useAgentEngine.setState({ error: (error as Error).message });
    }
}
export async function loadEngine() {
    if (storage.kind !== "server") return;
    try {
        const settings = await storage.workspacePreferences!.getItem<Settings>(key);
        if (settings) useAgentEngine.setState({ settings });
        void refreshEngine();
    } catch { useAgentEngine.setState({ error: "未能读取工作区 Agent 设置" }); }
}
export async function installEngine() {
    const { settings, status } = useAgentEngine.getState();
    const source = settings.source === "official" ? "官方源" : "项目 CDN";
    const show = (label: string) => useInstallProgress.setState(`${source} · ${label}`);
    show("开始下载…");
    useAgentEngine.setState({ error: undefined });
    try {
        await streamAgent("install", { source: settings.source }, ({ bytes, total, stage }) => {
            if (stage === "extract") show("正在解压…");
            else if (stage === "verify") show("正在校验程序…");
            else show(total ? `${Math.floor(bytes * 100 / total)}%` : `${(bytes / 1048576).toFixed(1)} MB`);
        });
        show("正在初始化…");
        if (!status?.installed && settings.pending === undefined && useAgentEngine.getState().settings.pending === undefined) await setEngineOptions({ pending: true });
        await refreshEngine();
    } catch (error) { useAgentEngine.setState({ error: (error as Error).message }); }
    finally { useInstallProgress.setState(""); }
}
