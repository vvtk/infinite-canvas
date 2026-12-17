import { chatKey, useAgentRuns } from "@workbench/stores/use-agent-runs";
import { useMatch } from "react-router-dom";
import { toast } from "sonner";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger } from "@infinite-canvas/plugin-sdk/ui/select";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { useAgentChatStore } from "@workbench/stores/use-agent-chat-store";
import { getTextAgentSettings, setTextAgentSettings, useConfigStore } from "@workbench/stores/use-config-store";
import type { AgentModelSettings, ReasoningEffort } from "@infinite-canvas/shared/model-execution";
import { Settings2 } from "lucide-react";
import { generationLevelLabels } from "@workbench/constant/labels";

const reasoningEfforts: ReasoningEffort[] = ["auto", "low", "medium", "high", "xhigh"];

export function AgentReasoningSelect({ value, gemini = false, disabled, onChange }: {
    value: ReasoningEffort;
    gemini?: boolean;
    disabled?: boolean;
    onChange(value: ReasoningEffort): void;
}) {
    const efforts = gemini ? reasoningEfforts.filter(value => value !== "xhigh") : reasoningEfforts;
    const label = generationLevelLabels[value] ?? value;
    return <Select value={value} onValueChange={effort => onChange(effort as ReasoningEffort)} disabled={disabled}>
        <SelectTrigger hideChevron aria-label="思考强度" title={`思考强度：${label}`}
            className="agent-panel-action size-8 shrink-0 justify-center border-0 p-0 dark:bg-transparent"><Settings2 className="size-4" /></SelectTrigger>
        <SelectContent side="top" align="start" data-canvas-shortcuts-ignore>
            <SelectGroup>
                <SelectLabel>思考强度</SelectLabel>
                {efforts.map(effort => <SelectItem key={effort} value={effort}>{generationLevelLabels[effort]}</SelectItem>)}
            </SelectGroup>
        </SelectContent>
    </Select>;
}

export function AgentChatSettings({ model }: { model: string }) {
    const projectId = useMatch("/canvas/:id")!.params.id!;
    const config = useConfigStore((state) => state.config);
    const settings = getTextAgentSettings(config, model);
    const threadId = useAgentChatStore(state => state.activeThreadIds[projectId]);
    const busy = useAgentRuns(state => Boolean(state.runs[chatKey(projectId, threadId)]));
    const update = (patch: Partial<AgentModelSettings>) => {
        void setTextAgentSettings(model, patch).catch(() => toast.error("模型设置尚未保存，请检查连接后重试。", { ...workbenchMessageOptions.error, id: "agent-model-save" }));
    };
    return <AgentReasoningSelect value={settings?.reasoningEffort ?? "auto"} gemini={settings?.gemini} disabled={busy || !settings}
        onChange={reasoningEffort => update({ reasoningEffort })} />;
}
