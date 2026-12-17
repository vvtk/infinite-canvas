import { toast } from "sonner";
import type { AgentModelSettings } from "@infinite-canvas/shared/model-execution";
import { AgentReasoningSelect } from "@workbench/components/agent/agent-chat-settings";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { getTextAgentSettings, setTextAgentSettings, useConfigStore } from "@workbench/stores/use-config-store";

/** Agent 思考强度保存在所选文本模型上。 */
export function CreateAgentSettings({ model }: { model: string }) {
    const config = useConfigStore((state) => state.config);
    const settings = getTextAgentSettings(config, model);
    const update = (patch: Partial<AgentModelSettings>) => {
        if (!settings) return;
        void setTextAgentSettings(model, patch).catch(() => toast.error("模型设置尚未保存，请检查连接后重试。", { ...workbenchMessageOptions.error, id: "create-agent-model-save" }));
    };
    return <AgentReasoningSelect value={settings?.reasoningEffort ?? "auto"} gemini={settings?.gemini} disabled={!settings}
        onChange={reasoningEffort => update({ reasoningEffort })} />;
}
