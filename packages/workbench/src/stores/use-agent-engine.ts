import { create } from "zustand";
import { agentSettingsKey, type AgentEngineId, type AgentSessionBinding, type CodexBinding } from "@infinite-canvas/shared/agent-runtime";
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
type State = { settings: Settings; status?: Status; error?: string; login?: { groupId: string; success: boolean } };
export const useAgentEngine = create<State>(() => ({ settings: { engine: "system", effort: "auto", source: "cdn" } }));
type InstallProgress = {
    open: boolean;
    stage: "idle" | "download" | "extract" | "verify" | "initialize" | "complete" | "failed";
    source?: Settings["source"];
    bytes: number;
    total: number;
    error?: string;
};
export const useInstallProgress = create<InstallProgress>(() => ({ open: false, stage: "idle", bytes: 0, total: 0 }));
export function isInstalling(stage: InstallProgress["stage"]) {
    return stage === "download" || stage === "extract" || stage === "verify" || stage === "initialize";
}
export function setEngineOptions(patch: Partial<Settings>) {
    const settings = { ...useAgentEngine.getState().settings, ...patch };
    useAgentEngine.setState({ settings });
    return (storage.workspacePreferences ?? storage.preferences).setItem(agentSettingsKey, settings);
}
export function codexOptions({ status, settings }: State, channels = useConfigStore.getState().config.channels) {
    const cloud = status?.cloud;
    const groups = channels.flatMap(channel => channel.groups.filter(group => !group.id.startsWith(accountChannelPrefix)).map(group => ({
        id: group.id, label: `${channel.name} · ${group.name}`, ready: !!channel.baseUrl && !!(group.hasApiKey || group.apiKey),
        models: group.models.filter(m => m.capability === "text").map(m => m.name),
    })));
    if (window.canvasDesktop) groups.unshift({ id: "cloud", label: "LLMRoam · 账号授权", ready: !!cloud?.ready, models: cloud?.models ?? [] });
    const selected = settings.group ? groups.find(g => g.id === settings.group) : window.canvasDesktop ? groups[0] : groups.find(g => g.ready && g.models.length) ?? groups[0];
    const model = (settings.model === "@default" ? cloud?.model : settings.model) || (selected?.models.includes("gpt-6.2-sol") ? "gpt-6.2-sol" : selected?.id === "cloud" ? cloud?.model : selected?.models[0]) || "";
    const groupId = selected?.id === "cloud" ? cloud?.groupId : selected?.id;
    const unavailable = storage.kind !== "server" ? "需要桌面端或 CLI 本地服务" : !status ? "正在读取安装状态"
        : !status.supported ? "当前平台暂不支持" : !status.installed ? "未安装" : "";
    const loginIssue = !selected ? "请先配置私人渠道" : selected.ready ? ""
        : selected.id === "cloud" ? cloud ? "账号未授权" : "未登录" : "请配置渠道地址和 API Key";
    const modelIssue = !selected?.models.length ? "暂无可用模型" : !model || !selected.models.includes(model) ? "请选择可用模型" : "";
    const binding: CodexBinding = { engineId: "codex", groupId: groupId ?? "", model: modelIssue ? "" : model, effort: settings.effort };
    return { groups, selected, unavailable, loginIssue, modelIssue, binding };
}
export function nativeModelsFor(state: State, binding: AgentSessionBinding) {
    if (binding.engineId !== "codex") return [];
    return codexOptions(state).groups.find(group =>
        (group.id === "cloud" ? state.status?.cloud?.groupId : group.id) === binding.groupId
    )?.models ?? [];
}
export function bindingFor(thread?: { binding?: AgentSessionBinding } | null, model?: string): AgentSessionBinding {
    const state = useAgentEngine.getState();
    const saved = thread?.binding;
    if (saved?.engineId === "codex") {
        if (saved.nativeThreadId || saved.groupId && saved.model) return saved;
        const { binding } = codexOptions(state);
        return !saved.groupId || saved.groupId === binding.groupId ? binding : saved;
    }
    if (saved?.textModel) return saved;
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
    let loginGroup: string | undefined;
    try {
        await channelWrites.flush();
        if (request !== revision) return;
        const status: Status = await (await localRequest("status")).json();
        if (request !== revision) return;
        useAgentEngine.setState({ status, error: undefined, login: undefined });
        const { binding, unavailable, loginIssue, modelIssue } = codexOptions(useAgentEngine.getState());
        if (unavailable || loginIssue) return;
        loginGroup = binding.groupId;
        await streamAgent("run", { mode: "check", binding }, () => {});
        if (request !== revision) return;
        useAgentEngine.setState({ login: { groupId: loginGroup, success: true } });
        loginGroup = undefined;
        if (!modelIssue && useAgentEngine.getState().settings.pending) await setEngineOptions({ engine: "codex", pending: false });
    } catch (error) {
        if (request === revision) useAgentEngine.setState({
            error: (error as Error).message, login: loginGroup ? { groupId: loginGroup, success: false } : undefined,
        });
    }
}
export async function loadEngine() {
    if (storage.kind !== "server") return;
    try {
        const settings = await storage.workspacePreferences!.getItem<Settings>(agentSettingsKey);
        if (settings) useAgentEngine.setState({ settings });
        void refreshEngine();
    } catch { useAgentEngine.setState({ error: "未能读取工作区 Agent 设置" }); }
}
export async function installEngine() {
    if (isInstalling(useInstallProgress.getState().stage)) return;
    const { settings, status } = useAgentEngine.getState();
    const update = useInstallProgress.setState;
    update({ stage: "download", source: settings.source, bytes: 0, total: 0, error: undefined });
    try {
        await streamAgent("install", { source: settings.source }, ({ bytes, total, stage }) => {
            update({ stage: stage ?? "download", bytes, total });
        });
    } catch (error) {
        update({ stage: "failed", error: (error as Error).message });
        return;
    }
    update({ stage: "initialize" });
    let settingsError: string | undefined;
    try {
        if (!status?.installed && settings.pending === undefined && useAgentEngine.getState().settings.pending === undefined) await setEngineOptions({ pending: true });
    } catch (error) { settingsError = (error as Error).message; }
    await refreshEngine();
    if (settingsError && !useAgentEngine.getState().error) useAgentEngine.setState({ error: settingsError });
    update({ stage: "complete" });
}
