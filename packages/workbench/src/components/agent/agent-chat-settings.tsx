import { AgentPermissionField } from "./agent-permission-field";
import { toast } from "sonner";
import { AgentModelSettingsPopover } from "@infinite-canvas/plugin-sdk/ui/agent-model-settings";
import type { AgentRuntimeSnapshot, CanvasTheme } from "@infinite-canvas/plugin-sdk";
import type { ReasoningEffort } from "@infinite-canvas/shared/model-execution";
import { getTextAgentSettings, setTextAgentSettings, useConfigStore } from "@workbench/stores/use-config-store";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";

export function AgentChatSettings({ session, model, native, theme, busy, compact }: {
    session: string; model: string; theme: CanvasTheme; busy: boolean; compact?(): void;
    native?: { effort?: string; snapshot?: AgentRuntimeSnapshot; change?(effort: ReasoningEffort): void };
}) {
    const config = useConfigStore(state => state.config);
    const settings = native ? undefined : getTextAgentSettings(config, model);
    return <AgentModelSettingsPopover key={native ? `codex:${model}` : model} theme={theme} open busy={busy}
        permission={<AgentPermissionField key={session} session={session} busy={busy} />}
        native={native && { ...native, model }} settings={settings} canCompact={!!compact} onCompact={() => compact?.()}
        update={patch => {
            if (native) {
                if (patch.reasoningEffort) native.change?.(patch.reasoningEffort);
                return;
            }
            if (settings) void setTextAgentSettings(model, patch).catch(() => toast.error("模型设置尚未保存，请检查连接后重试。", { ...workbenchMessageOptions.error, id: "agent-model-save" }));
        }} />;
}
