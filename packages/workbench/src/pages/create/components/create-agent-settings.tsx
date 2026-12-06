import { useState } from "react";
import { Settings2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import type { AgentModelSettings, ReasoningEffort } from "@infinite-canvas/shared/model-execution";
import { reasoningEffortLabel } from "@workbench/components/text-settings-panel";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { getTextAgentSettings, setTextAgentSettings, useConfigStore } from "@workbench/stores/use-config-store";

/** Agent 设置保存在所选文本模型上。 */
export function CreateAgentSettings() {
    const config = useConfigStore((state) => state.config);
    const settings = getTextAgentSettings(config, config.textModel);
    const [draft, setDraft] = useState<string | null>(null);
    const update = (patch: Partial<AgentModelSettings>) => {
        if (!settings || useConfigStore.getState().config.textModel !== config.textModel) return;
        void setTextAgentSettings(config.textModel, patch).catch(() => toast.error("模型设置尚未保存，请检查连接后重试。", { ...workbenchMessageOptions.error, id: "create-agent-model-save" }));
    };
    const efforts: ReasoningEffort[] = settings?.gemini ? ["auto", "low", "medium", "high"] : ["auto", "low", "medium", "high", "xhigh"];
    const commit = (input: HTMLInputElement) => {
        if (Number.isFinite(input.valueAsNumber)) {
            const next = Math.max(1, Math.round(input.valueAsNumber));
            if (next !== settings?.contextWindow) update({ contextWindow: next });
        }
        setDraft(null);
    };
    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Agent 设置" title="上下文、思考层级、联网搜索与自动压缩" disabled={!settings}><Settings2 className="size-4" /></Button>
            </PopoverTrigger>
            <PopoverContent side="top" align="start" sideOffset={6} className="w-72 space-y-3 p-3">
                <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                        <label htmlFor="create-agent-context-window" className="text-sm">上下文上限</label>
                        <div className="flex gap-1">
                            <Button type="button" variant="ghost" size="xs" onClick={() => update({ contextWindow: 200000 })}>200k</Button>
                            <Button type="button" variant="ghost" size="xs" onClick={() => update({ contextWindow: 1000000 })}>1m</Button>
                        </div>
                    </div>
                    <Input
                        id="create-agent-context-window"
                        type="number"
                        min={1}
                        step={1}
                        value={draft ?? settings?.contextWindow ?? ""}
                        onChange={(event) => {
                            const input = event.currentTarget;
                            setDraft(input.value);
                            if (!input.value && !input.validity.badInput) update({ contextWindow: undefined });
                            else if (input.valueAsNumber >= 1) update({ contextWindow: input.valueAsNumber });
                        }}
                        onBlur={(event) => commit(event.currentTarget)}
                        onKeyDown={(event) => { if (event.key === "Enter") commit(event.currentTarget); }}
                    />
                    <p className="text-[11px] leading-5 text-muted-foreground">达到上限的 80% 时自动压缩较早对话，保留最近两轮原文；压缩请求的 Token 也会记录在会话里。</p>
                </div>
                <div className="flex items-center justify-between gap-3 text-sm">
                    <label htmlFor="create-agent-reasoning-effort">思考层级</label>
                    <Select value={settings?.reasoningEffort ?? config.reasoningEffort} onValueChange={(value) => update({ reasoningEffort: value as ReasoningEffort })}>
                        <SelectTrigger id="create-agent-reasoning-effort" className="h-8 w-28"><SelectValue /></SelectTrigger>
                        <SelectContent position="popper" align="end" side="top">
                            {efforts.map((value) => <SelectItem key={value} value={value}>{reasoningEffortLabel(value)}</SelectItem>)}
                        </SelectContent>
                    </Select>
                </div>
                <p className="text-[11px] leading-5 text-muted-foreground">选择具体层级后会请求模型的思考摘要；「自动」不强制发送 reasoning，兼容不支持该参数的网关。</p>
                <label className="flex items-center justify-between gap-3 text-sm">
                    联网搜索
                    <Switch size="sm" aria-label="联网搜索" checked={settings?.webSearch ?? false} disabled={!settings} onCheckedChange={(webSearch) => update({ webSearch })} />
                </label>
                <label className="flex items-center justify-between gap-3 text-sm">
                    自动压缩
                    <Switch
                        size="sm"
                        aria-label="自动压缩"
                        checked={Boolean(settings?.contextWindow) && settings?.autoCompact !== false}
                        disabled={!settings?.contextWindow}
                        onCheckedChange={(autoCompact) => update({ autoCompact })}
                    />
                </label>
            </PopoverContent>
        </Popover>
    );
}
