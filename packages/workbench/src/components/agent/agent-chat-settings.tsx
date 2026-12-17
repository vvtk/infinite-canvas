import { chatKey, useAgentRuns } from "@workbench/stores/use-agent-runs";
import { useMatch } from "react-router-dom";
import { toast } from "sonner";
import { AgentModelSettingsPopover } from "@infinite-canvas/plugin-sdk/ui/agent-model-settings";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { sendAgentMessage } from "@workbench/services/api/agent-chat";
import { useAgentChatStore } from "@workbench/stores/use-agent-chat-store";
import { useAgentStore } from "@workbench/stores/use-agent-store";
import { getTextAgentSettings, setTextAgentSettings, useConfigStore } from "@workbench/stores/use-config-store";
import type { AgentModelSettings } from "@infinite-canvas/shared/model-execution";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import "./agent-chat-settings.css";

export function AgentChatSettings() {
    const projectId = useMatch("/canvas/:id")!.params.id!;
    const config = useConfigStore((state) => state.config);
    const settings = getTextAgentSettings(config, config.textModel);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const threadId = useAgentChatStore(state => state.activeThreadIds[projectId]);
    const busy = useAgentRuns(state => Boolean(state.runs[chatKey(projectId, threadId)]));
    const panelOpen = useAgentStore((state) => state.panelOpen);
    const canCompact = useAgentChatStore((state) => {
        const thread = state.threads.find((thread) => thread.id === state.activeThreadIds[projectId]);
        return !state.storageError && Boolean(thread && !state.receiving.has(thread.id) && (thread.contextMessages ?? thread.messages).filter((message) => message.role === "user").length > 2);
    });
    const update = (patch: Partial<AgentModelSettings>) => {
        if (useConfigStore.getState().config.textModel !== config.textModel) return;
        void setTextAgentSettings(config.textModel, patch).catch(() => toast.error("模型设置尚未保存，请检查连接后重试。", { ...workbenchMessageOptions.error, id: "agent-model-save" }));
    };
    return <AgentModelSettingsPopover key={panelOpen ? config.textModel : null}
        open={panelOpen} theme={theme} busy={busy} canCompact={canCompact}
        settings={settings}
        update={update} onCompact={() => void sendAgentMessage(projectId, "", { compact: true })} />;
}
