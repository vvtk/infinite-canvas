import { StorageError } from "@infinite-canvas/shared/storage-data";
import { useMemo } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { nanoid } from "nanoid";
import { toast } from "sonner";

import { createSettingsWriter } from "@workbench/utils/settings-writer";
import { takeChannelImportFromUrl, type ChannelImport } from "@workbench/services/channels/import-link";
import { privateChannelsRestricted } from "@workbench/services/site-settings";
import { channels } from "@workbench/services/channels/runtime";
import { defaultCallScriptId } from "@workbench/lib/model-utils";
import { defaultGenerationOptions, normalizeGenerationOptions, type GenerationOptions } from "@workbench/lib/generation-options";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { listCallScripts, useCallScriptStore } from "./use-call-script-store";
import { builtinCallScripts } from "@infinite-canvas/model-runtime/call-scripts/builtin";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { isDefaultLayerSplitModel, type SystemModel } from "../../../../shared/system-channel";
import type { ModelChannel, ModelGroup, ChannelModel } from "@infinite-canvas/shared/channels";
import { accountChannelPrefix, decodeGroupModel, groupModelSeparator, modelOptionName, type CallScript, type ModelCapability } from "@infinite-canvas/shared/models";
import type { AgentModelSettings, ModelCall, ReasoningEffort } from "@infinite-canvas/shared/model-execution";

export { accountChannelPrefix, decodeGroupModel, modelOptionName } from "@infinite-canvas/shared/models";

export type AiConfig = {
    agentSettings?: AgentModelSettings;
    channelMode: "remote" | "local";
    baseUrl: string;
    apiKey: string;
    channels: ModelChannel[];
    model: string;
    imageModel: string;
    layerSplitModel: string;
    videoModel: string;
    textModel: string;
    audioModel: string;
    audioVoice: string;
    audioFormat: string;
    audioSpeed: string;
    audioInstructions: string;
    videoSize: string;
    videoSeconds: string;
    vquality: string;
    videoGenerateAudio: string;
    videoWatermark: string;
    videoMode: string;
    systemPrompt: string;
    reasoningEffort: ReasoningEffort;
    models: string[];
    quality: string;
    size: string;
    background: string;
    count: string;
    canvasImageCount: string;
    proxyEnabled: boolean;
    proxyUrl: string;
    autoFocusOnSelect: boolean;
    /** 适用于已有内容的图片、文本、视频、音频节点再次生成。 */
    nodeRegenerateBehavior: "new-node" | "overwrite" | "append";
    generationOptions: GenerationOptions;
};

export const CONFIG_STORE_KEY = "infinite-canvas-v1:ai_config_store";
const OPENAI_BASE_URL = "https://api.openai.com";
export const LOCAL_PROXY_PACKAGE = "@basketikun/canvas-proxy";
export const DEFAULT_LOCAL_PROXY_URL = "http://127.0.0.1:23210";

export const defaultConfig: AiConfig = {
    channelMode: "local",
    baseUrl: OPENAI_BASE_URL,
    apiKey: "",
    channels: [{ id: "default", name: "默认渠道", baseUrl: "", groups: [] }],
    model: "",
    imageModel: "",
    layerSplitModel: "",
    videoModel: "",
    textModel: "",
    audioModel: "",
    audioVoice: "alloy",
    audioFormat: "mp3",
    audioSpeed: "1",
    audioInstructions: "",
    videoSize: "1280x720",
    videoSeconds: "6",
    vquality: "720",
    videoGenerateAudio: "true",
    videoWatermark: "false",
    videoMode: "frames",
    systemPrompt: "",
    reasoningEffort: "auto",
    models: [],
    quality: "auto",
    size: "1:1",
    background: "",
    count: "1",
    canvasImageCount: "3",
    proxyEnabled: false,
    proxyUrl: DEFAULT_LOCAL_PROXY_URL,
    autoFocusOnSelect: false,
    nodeRegenerateBehavior: "new-node",
    generationOptions: defaultGenerationOptions,
};

export type AccountSettingsSection = "usage" | "permissions" | "authorization";
type ConfigSelection = { tab: string; agentTab?: "agent" | "mcp"; channelId?: string; groupId?: string; accountSection?: AccountSettingsSection; preferenceField?: "layerSplitModel" };

type ConfigStore = {
    config: AiConfig;
    isConfigOpen: boolean;
    configSelection: ConfigSelection;
    configModel: string | null;
    autoFetchGroupId: string | null;
    shouldPromptContinue: boolean;
    updateConfig: <K extends Exclude<keyof AiConfig, "channels">>(key: K, value: AiConfig[K]) => void;
    isAiConfigReady: (config: AiConfig, model: string) => boolean;
    openConfigDialog: (shouldPromptContinue?: boolean, tab?: string | ConfigSelection, model?: string) => void;
    setConfigDialogOpen: (isOpen: boolean) => void;
    clearPromptContinue: () => void;
};

export function boolConfig(value: string, fallback: boolean) {
    return value ? value === "true" : fallback;
}

export function findModelGroup(channels: ModelChannel[], groupId: string) {
    for (const channel of channels) {
        const group = channel.groups.find((item) => item.id === groupId);
        if (group) return { channel, group };
    }
}

let accountModels: { groupId: string; byName: Map<string, SystemModel> } | undefined;

export function setAccountModels(groupId: string | null, models: SystemModel[] = []) {
    accountModels = groupId ? { groupId, byName: new Map(models.map((model) => [model.name, model])) } : undefined;
    useConfigStore.setState(({ config }) => ({ config: { ...config, models: modelOptionsFromChannels(config.channels) } }));
}

function accountModel(groupId: string, name: string) {
    return accountModels?.groupId === groupId ? accountModels.byName.get(name) : undefined;
}

function effectiveChannelModels(group: ModelGroup) {
    if (!group.id.startsWith(accountChannelPrefix)) return group.models;
    if (accountModels?.groupId !== group.id) return [];
    return Array.from(accountModels.byName.values(), ({ name, capability }) => ({
        name, capability, agentSettings: group.models.find(model => model.name === name)?.agentSettings,
    }));
}

export function findGroupModel(config: AiConfig, value: string) {
    const decoded = decodeGroupModel(value);
    if (decoded) {
        const target = findModelGroup(config.channels, decoded.groupId);
        return target && { ...target, model: effectiveChannelModels(target.group).find((item) => item.name === decoded.model) };
    }
    const matches = config.channels.flatMap((channel) => channel.groups.flatMap((group) => effectiveChannelModels(group).filter((model) => model.name === value).map((model) => ({ channel, group, model }))));
    return matches.length === 1 ? matches[0] : undefined;
}

/** 原视频任务使用已保存的模型标识，调用方仍须核对原渠道指纹。 */
export function findVideoTaskModel(config: AiConfig, value: string) {
    const decoded = decodeGroupModel(value);
    if (decoded?.model && decoded.groupId === accountModels?.groupId) {
        const target = findModelGroup(config.channels, decoded.groupId);
        const model: ChannelModel = { name: decoded.model, capability: "video" };
        return target && { ...target, model };
    }
    return findGroupModel(config, value);
}

function accountModelScript(groupId: string, name: string): CallScript | undefined {
    const model = accountModel(groupId, name);
    if (!model) return;
    if (!model.script?.trim()) return builtinCallScripts.find((script) => script.id === defaultCallScriptId(name, model.capability));
    return { id: `system-channel:${groupId}:${name}`, name: "系统调用脚本", description: "", capability: model.capability, source: model.script };
}

export function modelRuntimeScripts(call: ModelCall) {
    const directory = useCallScriptStore.getState();
    if (!call.groupId.startsWith(accountChannelPrefix)) return directory;
    const script = accountModelScript(call.groupId, call.model);
    if (!script || script.id !== call.scriptId) throw new ModelExecutionError("MODEL_CONFIG_MISSING");
    return { scripts: [script], removedBuiltinIds: [], pluginScripts: [] };
}

export function modelCapabilityOf(config: AiConfig, value: string): ModelCapability | undefined {
    return findGroupModel(config, value)?.model?.capability;
}

export function resolveModelForCapability(config: AiConfig, currentModel: string | undefined, capability: ModelCapability) {
    const defaultModel = capability === "image" ? config.imageModel : capability === "video" ? config.videoModel : capability === "audio" ? config.audioModel : config.textModel;
    for (const model of [currentModel, defaultModel]) {
        if (!model) continue;
        const configuredCapability = modelCapabilityOf(config, model);
        // Keep unavailable selections visible so the readiness check blocks the
        // request. Only a known capability switch may choose another model.
        if (!configuredCapability || configuredCapability === capability) return model;
    }
    return "";
}

export function selectableModelsByCapability(config: AiConfig, capability?: ModelCapability) {
    if (!capability) return config.models;
    return config.channels.flatMap((channel) => channel.groups.flatMap((group) => effectiveChannelModels(group).filter((model) => model.capability === capability).map((model) => encodeGroupModel(group.id, model.name))));
}

export function getModelConfigIssue(config: AiConfig, value: string, scripts: CallScript[] = listCallScripts(), requestedScriptId?: string) {
    const decoded = decodeGroupModel(value);
    const name = modelOptionName(value);
    const { channel, group, model } = findGroupModel(config, value) || {};
    const managed = group?.id.startsWith(accountChannelPrefix) && model ? accountModelScript(group.id, model.name) : undefined;
    const scriptId = requestedScriptId ?? managed?.id ?? (model && (model.scriptId ?? defaultCallScriptId(model.name, model.capability)));
    const script = group?.id.startsWith(accountChannelPrefix) ? (managed?.id === scriptId ? managed : undefined) : scripts.find((item) => item.id === scriptId);
    let reason: string;
    if (!value) reason = "modelRequired";
    else if (decoded && !group) reason = "groupUnavailable";
    else if (!channel || !group || !model) reason = "modelUnavailable";
    else if (!channel.baseUrl) reason = "baseUrlRequired";
    else if (!group.apiKey && !group.hasApiKey) reason = "apiKeyRequired";
    else if (!scriptId) reason = "scriptRequired";
    else if (!script) reason = "scriptUnavailable";
    else if (script.capability !== model.capability) reason = "scriptCapabilityMismatch";
    else if (!script.source) reason = "scriptEmpty";
    else return null;
    return { message: ({ "modelRequired": "尚未选择模型，请关闭设置，在生成面板选择模型后重新发送。", "groupUnavailable": `模型「${name}」原来使用的渠道或分组已不存在，请在生成面板重新选择。`, "modelUnavailable": `当前分组无法确定模型「${name}」，请添加该模型，或在生成面板重新选择对应分组的模型。`, "baseUrlRequired": `渠道「${channel?.name}」未填写服务地址，请编辑该渠道并填写服务地址。`, "apiKeyRequired": `分组「${group?.name}」未填写密钥，请编辑该分组并填写 API Key。`, "scriptRequired": `模型「${name}」尚未选择调用方式，请在渠道设置中选择。`, "scriptUnavailable": `模型「${name}」所选调用方式已被删除或不可用，请在渠道设置中重新选择。`, "scriptCapabilityMismatch": `模型「${name}」所选调用方式与模型用途不匹配，请在渠道设置中重新选择。`, "scriptEmpty": `模型「${name}」所选调用方式没有内容，请重新选择或补全调用脚本。` } as Record<string, string>)[reason], channelId: channel?.id, groupId: group?.id };
}

export const useConfigStore = create<ConfigStore>()(persist(
    (set) => ({
        config: defaultConfig,
        isConfigOpen: false,
        configSelection: { tab: "builtin:preferences" },
        configModel: null,
        autoFetchGroupId: null,
        shouldPromptContinue: false,
        updateConfig: (key, value) => set((state) => ({ config: { ...state.config, [key]: value } })),
        isAiConfigReady: (config, model) => !getModelConfigIssue(config, model),
        openConfigDialog: (shouldPromptContinue = false, tab = "builtin:preferences", configModel: string | null = null) => set({ isConfigOpen: true, shouldPromptContinue, configSelection: typeof tab === "string" ? { tab } : tab, configModel }),
        setConfigDialogOpen: (isConfigOpen) => set({ isConfigOpen, configModel: null }),
        clearPromptContinue: () => set({ shouldPromptContinue: false }),
    }),
    {
        name: CONFIG_STORE_KEY,
        storage: createJSONStorage(() => localStorage),
        version: 3,
        partialize: (state) => ({ config: { ...state.config, channels: [], models: [], apiKey: "", baseUrl: "" } }),
        merge: (persisted, current) => ({ ...current, config: { ...defaultConfig, ...(persisted as Pick<ConfigStore, "config"> | undefined)?.config, channels: [], models: [] } }),
    },
));

export function useEffectiveConfig() {
    const config = useConfigStore((state) => state.config);
    return useMemo(() => ({ ...config, channelMode: "local" as const }), [config]);
}

/**
 * 按模型名称去重，未选择调用方式的模型按名称和用途预选脚本。
 */
export function normalizeChannelModels(models: ChannelModel[]): ChannelModel[] {
    const seen = new Set<string>();
    return models.filter((model) => {
        if (seen.has(model.name)) return false;
        seen.add(model.name);
        return true;
    }).map((model) => ({ ...model, scriptId: model.scriptId ?? defaultCallScriptId(model.name, model.capability) }));
}

export function createModelGroup({ id = nanoid(), name = "新分组", apiKey = "", hasApiKey = false, models = [] }: Partial<ModelGroup> = {}): ModelGroup {
    return { id, name, apiKey, hasApiKey, models: normalizeChannelModels(models) };
}

export function createModelChannel({ id = nanoid(), name = "新渠道", baseUrl = "", groups = [] }: Partial<ModelChannel> = {}): ModelChannel {
    return { id, name, baseUrl, groups: groups.map(createModelGroup) };
}

export function encodeGroupModel(groupId: string, model: string) {
    return `${groupId}${groupModelSeparator}${model}`;
}


export function modelOptionLabel(config: AiConfig, value: string) {
    const decoded = decodeGroupModel(value);
    if (!decoded) return value;
    const target = findModelGroup(config.channels, decoded.groupId);
    return target ? `${decoded.model}（${target.channel.name} / ${target.group.name}）` : decoded.model;
}

export function modelOptionsFromChannels(channels: ModelChannel[]) {
    return channels.flatMap((channel) => channel.groups.flatMap((group) => effectiveChannelModels(group).map((model) => encodeGroupModel(group.id, model.name))));
}

export function normalizeModelOptionValue(value: string | undefined, channels: ModelChannel[]) {
    if (!value) return "";
    if (decodeGroupModel(value)) return value;
    const matches = channels.flatMap((channel) => channel.groups.filter((group) => group.models.some((model) => model.name === value)));
    return matches.length === 1 ? encodeGroupModel(matches[0].id, value) : value;
}

export function resolveModelRequestConfig(config: AiConfig, value: string, requestedScriptId?: string): ModelCall {
    const issue = getModelConfigIssue(config, value, undefined, requestedScriptId);
    if (issue) throw new Error(issue.message);
    const { channel, group, model } = findGroupModel(config, value)!;
    const managed = accountModelScript(group.id, model!.name);
    const scriptId = requestedScriptId ?? managed?.id ?? model!.scriptId ?? defaultCallScriptId(model!.name, model!.capability);
    const callScript = managed ?? listCallScripts().find((item) => item.id === scriptId)!;
    return buildModelCall(config, channel, group, model!, scriptId, callScript.source);
}

export function resolveVideoTaskRequestConfig(config: AiConfig, value: string, scriptId: string, script: string): ModelCall {
    const target = findVideoTaskModel(config, value);
    if (target?.group.id.startsWith(accountChannelPrefix)) {
        const { channel, group, model } = target;
        if (!model || accountModels?.groupId !== group.id || !channel.baseUrl || (!group.apiKey && !group.hasApiKey) || !script.trim()) throw new ModelExecutionError("MODEL_CONFIG_MISSING");
        return buildModelCall(config, channel, group, model, scriptId, script);
    }
    return { ...resolveModelRequestConfig(config, value, scriptId), script };
}

function buildModelCall(config: AiConfig, channel: ModelChannel, group: ModelGroup, model: ChannelModel, scriptId: string, script: string): ModelCall {
    return {
        groupId: group.id,
        model: model.name,
        baseUrl: channel.baseUrl,
        apiKey: group.apiKey,
        systemPrompt: config.systemPrompt,
        reasoningEffort: config.reasoningEffort,
        scriptId,
        script,
        agentSettings: model.capability === "text" ? effectiveAgentSettings(group.id, model.agentSettings) : model.agentSettings,
    };
}

export function normalizeLocalProxyUrl(value: string) {
    const trimmed = value.trim().replace(/\/+$/, "");
    if (!trimmed) return "";
    return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

export const channelWrites = createSettingsWriter(async (value: ModelChannel[]) => {
    try {
        const saved = await channels.save(value);
        if (useConfigStore.getState().config.channels === value) {
            useConfigStore.setState((state) => ({ config: withChannels(state.config, saved) }));
        }
    } catch (error) {
        throw error instanceof StorageError ? error : new StorageError("STORAGE_UNAVAILABLE");
    }
});

export async function loadChannelConfig(importUrl = true) {
    const credentials = importUrl ? takeChannelImportFromUrl() : undefined;
    const saved = await channels.load();
    const initial = saved === null ? await channels.save(defaultConfig.channels) : saved;
    useConfigStore.setState((state) => ({ config: withChannels(state.config, initial.map(createModelChannel)) }));
    if (credentials) void importChannelCredentials(credentials);
}

/** 补齐渠道与分组，模型由渠道设置面板自动拉取。 */
export async function importChannelCredentials({ baseUrl, apiKey }: ChannelImport, signal?: AbortSignal) {
    if (signal?.aborted || privateChannelsRestricted()) return;
    if (apiKey) toast.warning("温馨提示：您的密钥出现在了网页地址中，建议使用完后轮换密钥，避免泄漏。", { ...workbenchMessageOptions.warning, duration: 15000 });
    const current = useConfigStore.getState().config.channels;
    const existing = current.find((item) => !item.id.startsWith(accountChannelPrefix) && item.baseUrl.replace(/\/+$/, "") === baseUrl);
    const sameKey = existing?.groups.find((item) => item.apiKey === apiKey);
    if (existing && (!apiKey || sameKey)) {
        useConfigStore.setState({ isConfigOpen: true, configSelection: { tab: "builtin:channels", channelId: existing.id, groupId: sameKey?.id ?? existing.groups[0]?.id } });
        return;
    }
    let host: string[];
    try {
        host = new URL(baseUrl).hostname.split(".");
    } catch {
        toast.error("链接中的服务地址无效，需要以 http:// 或 https:// 开头。", workbenchMessageOptions.error);
        return;
    }
    const channel = existing ?? createModelChannel({ name: host.at(-2) ?? host[0], baseUrl });
    const group = createModelGroup({ name: `分组 ${channel.groups.length + 1}`, apiKey: apiKey ?? "", hasApiKey: Boolean(apiKey) });
    const next = { ...channel, groups: [...channel.groups, group] };
    try {
        await updateChannels(existing ? current.map((item) => item === existing ? next : item) : [...current, next]);
        if (signal?.aborted || privateChannelsRestricted()) return;
        useConfigStore.setState({ isConfigOpen: true, configSelection: { tab: "builtin:channels", channelId: channel.id, groupId: group.id }, autoFetchGroupId: apiKey ? group.id : null });
    } catch {
        if (!signal?.aborted) toast.error("无法保存链接中的渠道配置，请重试。", workbenchMessageOptions.error);
    }
}

function effectiveAgentSettings(groupId: string, settings?: AgentModelSettings) {
    return {
        ...settings,
        contextWindow: settings?.contextWindow ?? 200_000,
        autoCompact: settings?.autoCompact ?? true,
        webSearch: settings?.webSearch ?? groupId.startsWith(accountChannelPrefix),
    };
}

export function getTextAgentSettings(config: AiConfig, value: string) {
    const target = findGroupModel(config, value);
    if (target?.model?.capability !== "text") return undefined;
    const { model, group } = target;
    const settings = effectiveAgentSettings(group.id, model.agentSettings);
    return { ...settings, reasoningEffort: settings.reasoningEffort ?? config.reasoningEffort, gemini: (model.scriptId ?? defaultCallScriptId(model.name, model.capability)) === "gemini-text" };
}

export async function setTextAgentSettings(value: string, patch: AgentModelSettings) {
    const { config } = useConfigStore.getState();
    const target = findGroupModel(config, value);
    if (!target?.model) throw new Error("模型设置尚未保存，所选模型已不可用。");
    const name = target.model.name;
    const model = { ...target.model, agentSettings: { ...target.model.agentSettings, ...patch } };
    const previous = config.channels;
    const write = updateChannels(previous.map(channel => channel.id !== target.channel.id ? channel : {
        ...channel, groups: channel.groups.map(group => {
            if (group.id !== target.group.id) return group;
            const models = group.models.some(item => item.name === name)
                ? group.models.map(item => item.name === name ? { ...item, agentSettings: model.agentSettings } : item)
                : [...group.models, model];
            return { ...group, models };
        }),
    }));
    const pending = useConfigStore.getState().config.channels;
    try { await write; }
    catch (error) {
        useConfigStore.setState(state => state.config.channels === pending ? { config: withChannels(state.config, previous) } : state);
        throw error;
    }
}

export function updateChannels(value: ModelChannel[]) {
    value = value.map(createModelChannel);
    useConfigStore.setState((state) => ({ config: withChannels(state.config, value) }));
    return channelWrites.save(value);
}

function withChannels(config: AiConfig, channels: ModelChannel[]): AiConfig {
    const next: AiConfig = {
        ...config,
        channels,
        models: modelOptionsFromChannels(channels),
    };
    return {
        ...next,
        generationOptions: normalizeGenerationOptions(config.generationOptions),
        imageModel: pickDefaultModel(next, "image", config.imageModel),
        layerSplitModel: config.layerSplitModel ? normalizeModelOptionValue(config.layerSplitModel, next.channels) : selectableModelsByCapability(next, "image").find(value => isDefaultLayerSplitModel(modelOptionName(value))) ?? "",
        videoModel: pickDefaultModel(next, "video", config.videoModel),
        textModel: pickDefaultModel(next, "text", config.textModel),
        audioModel: pickDefaultModel(next, "audio", config.audioModel),
    };
}

function pickDefaultModel(config: AiConfig, capability: ModelCapability, current: string) {
    const options = selectableModelsByCapability(config, capability);
    const normalized = normalizeModelOptionValue(current, config.channels);
    return current ? normalized : options[0] || "";
}

