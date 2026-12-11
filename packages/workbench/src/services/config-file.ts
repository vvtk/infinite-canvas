import type { ObjectStorageConfig } from "@infinite-canvas/shared/object-storage";
import { defaultWorkspaceConfig, workspaceConfigSchema, type WorkspaceConfig } from "@infinite-canvas/shared/workspace-config";
import { getCloudWeb } from "./cloud/runtime";
import { privateChannelsRestricted } from "./site-settings";
import { accountChannelPrefix } from "@workbench/features/llmroam/credentials";
import { workspaceConfig } from "./workspace-config/runtime";
import saveAs from "file-saver";

import { callScriptsSaved, updateCallScripts, useCallScriptStore } from "@workbench/stores/use-call-script-store";
import type { CallScript } from "@infinite-canvas/shared/models";
import { updateChannels, channelWrites, useConfigStore, type AiConfig } from "@workbench/stores/use-config-store";
import { workspaceConfigWrites, saveWorkspaceConfig } from "@workbench/stores/use-workspace-config-store";
import { usePromptSourceStore, type PromptSourceSchedule } from "@workbench/stores/use-prompt-source-store";
import type { PromptSource } from "@workbench/services/api/prompt-source-presets";

type AppConfigFile = {
    app: "infinite-canvas";
    version: 7;
    exportedAt: string;
    config: AiConfig;
    callScripts: { scripts: CallScript[]; removedBuiltinIds: string[] };
    syncConnections: WorkspaceConfig["syncConnections"];
    objectStorage: ObjectStorageConfig;
    promptSources?: {
        sources: PromptSource[];
        schedule: PromptSourceSchedule;
    };
};

export async function exportAppConfig() {
    await Promise.all([callScriptsSaved, channelWrites.flush(), workspaceConfigWrites.flush()]);
    const { config } = useConfigStore.getState();
    const { syncConnections, objectStorage } = await workspaceConfig.load() ?? defaultWorkspaceConfig;
    const { scripts, removedBuiltinIds } = useCallScriptStore.getState();
    const data: AppConfigFile = { app: "infinite-canvas", version: 7, exportedAt: new Date().toISOString(), config, callScripts: { scripts, removedBuiltinIds }, syncConnections, objectStorage };
    if (!getCloudWeb()) {
        const { sources, schedule } = usePromptSourceStore.getState();
        data.promptSources = { sources, schedule };
    }
    saveAs(new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" }), "infinite-canvas-config.json");
}

export async function importAppConfig(file: File) {
    let data: AppConfigFile;
    try {
        data = JSON.parse(await file.text());
    } catch {
        throw new Error("配置文件格式不正确");
    }
    const localSources = !getCloudWeb();
    if (data.app !== "infinite-canvas" || data.version !== 7 || !Array.isArray(data.config?.channels) || !data.syncConnections || !data.objectStorage || !Array.isArray(data.callScripts?.scripts) || !Array.isArray(data.callScripts.removedBuiltinIds)) throw new Error("配置文件格式不正确");
    const workspace = workspaceConfigSchema.safeParse({ syncConnections: data.syncConnections, objectStorage: data.objectStorage });
    if (!workspace.success) throw new Error("配置文件格式不正确");
    const config = data.config;
    await Promise.all([channelWrites.flush(), workspaceConfigWrites.flush()]);
    const { scripts, removedBuiltinIds } = data.callScripts;
    await updateCallScripts(() => ({ scripts, removedBuiltinIds }));
    const importPrivateChannels = !privateChannelsRestricted();
    if (importPrivateChannels) {
        const currentChannels = useConfigStore.getState().config.channels;
        const managed = currentChannels.filter((channel) => channel.id.startsWith(accountChannelPrefix));
        const currentGroups = currentChannels.flatMap((channel) => channel.groups);
        const imported = config.channels.filter((channel) => !channel.id.startsWith(accountChannelPrefix));
        await updateChannels([...imported.map((channel) => ({ ...channel, groups: channel.groups.map((group) => {
            const current = currentGroups.find((item) => item.id === group.id);
            return { ...group, hasApiKey: Boolean(group.apiKey || (group.hasApiKey && (current?.apiKey || current?.hasApiKey))) };
        }) })), ...managed]);
    }
    await saveWorkspaceConfig(workspace.data);
    useConfigStore.setState(({ config: current }) => ({ config: !importPrivateChannels || privateChannelsRestricted() ? {
        ...config, channels: current.channels, models: current.models,
        baseUrl: current.baseUrl, apiKey: current.apiKey, channelMode: current.channelMode,
        model: current.model, imageModel: current.imageModel, layerSplitModel: current.layerSplitModel, videoModel: current.videoModel,
        textModel: current.textModel, audioModel: current.audioModel,
    } : { ...config, channels: current.channels, models: current.models } }));
    if (localSources && data.promptSources) usePromptSourceStore.getState().saveConfig(data.promptSources);
}
