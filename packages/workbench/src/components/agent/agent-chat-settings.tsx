import { useMatch } from "react-router-dom";
import { toast } from "sonner";
import { AgentModelSettingsPopover } from "@infinite-canvas/plugin-sdk/ui/agent-model-settings";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { sendAgentMessage } from "@workbench/services/api/agent-chat";
import { useAgentChatStore } from "@workbench/stores/use-agent-chat-store";
import { useAgentStore } from "@workbench/stores/use-agent-store";
import { findGroupModel, updateChannels, useConfigStore } from "@workbench/stores/use-config-store";
import type { AgentModelSettings } from "@infinite-canvas/shared/model-execution";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import "./agent-chat-settings.css";

export function AgentChatSettings() {
    const projectId = useMatch("/canvas/:id")!.params.id!;
    const config = useConfigStore((state) => state.config);
    const target = findGroupModel(config, config.textModel);
    const settings = target?.model?.agentSettings;
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const busy = useAgentStore((state) => Boolean(state.runningThreadId));
    const panelOpen = useAgentStore((state) => state.panelOpen);
    const canCompact = useAgentChatStore((state) => {
        const thread = state.threads.find((thread) => thread.id === state.activeThreadIds[projectId]);
        return !state.storageError && Boolean(thread && !state.receiving.has(thread.id) && (thread.contextMessages ?? thread.messages).filter((message) => message.role === "user").length > 2);
    });
    const update = (patch: Partial<AgentModelSettings>) => {
        const current = useConfigStore.getState().config;
        if (!target?.model || current.textModel !== config.textModel) return;
        const name = target.model.name;
        void updateChannels(current.channels.map((channel) => channel.id !== target.channel.id ? channel : {
            ...channel, groups: channel.groups.map((group) => group.id !== target.group.id ? group : {
                ...group, models: group.models.map((model) => model.name !== name ? model : { ...model, agentSettings: { ...model.agentSettings, ...patch } }),
            }),
        })).catch(() => toast.error("模型设置尚未保存，请检查连接后重试。", { ...workbenchMessageOptions.error, id: "agent-model-save" }));
    };
    return <AgentModelSettingsPopover key={panelOpen ? config.textModel : null}
        open={panelOpen} theme={theme} busy={busy} canCompact={canCompact}
        settings={target?.model && { ...settings, reasoningEffort: settings?.reasoningEffort ?? config.reasoningEffort, gemini: target.model.scriptId === "gemini-text" }}
        update={update} onCompact={() => void sendAgentMessage(projectId, "", { compact: true })} />;
}
