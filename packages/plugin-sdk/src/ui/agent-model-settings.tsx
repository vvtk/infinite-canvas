import { useId, useState, type ReactNode } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { Settings2 } from "lucide-react";
import type { AgentModelSettings, ReasoningEffort } from "@infinite-canvas/shared/model-execution";
import type { AgentRuntimeSnapshot, CanvasTheme } from "../types";
import { Button } from "./button";
import { Input } from "./input";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select";
import { Switch } from "./switch";

export const effortLabels: Record<ReasoningEffort, string> = { auto: "自动", low: "低", medium: "中", high: "高", xhigh: "极高" };

export function AgentModelSettingsPopover({ native, settings, theme, open, busy, canCompact, update, onCompact, onOpenChange, permission, children, compactDisabledReason, settingsError, triggerLabel, triggerClassName, canvasTrigger }: {
    native?: { model?: string; effort?: string; snapshot?: AgentRuntimeSnapshot };
    settings?: AgentModelSettings & { reasoningEffort: ReasoningEffort; gemini: boolean };
    theme: CanvasTheme;
    open: boolean;
    busy: boolean;
    canCompact: boolean;
    update(patch: Partial<AgentModelSettings>): void;
    onCompact(): void;
    onOpenChange?(open: boolean): void;
    permission?: ReactNode;
    children?: ReactNode;
    compactDisabledReason?: string;
    settingsError?: string;
    triggerLabel?: string;
    triggerClassName?: string;
    canvasTrigger?: boolean;
}) {
    const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
    const [popup, setPopup] = useState<HTMLDivElement | null>(null);
    const container = trigger?.closest<HTMLElement>('dialog[open], [role="dialog"]');
    const contextId = useId();
    const effortId = useId();
    const efforts = (Object.keys(effortLabels) as ReasoningEffort[]).filter(value => value !== "xhigh" || !settings?.gemini);
    const finishNumberEdit = () => {
        const input = document.activeElement;
        if (input instanceof HTMLInputElement && input.id === contextId) input.blur();
    };

    const snapshot = native?.snapshot?.config.engine === "codex" ? native.snapshot : undefined;
    const effort = native ? snapshot?.config.reasoningEffort ?? native.effort : settings?.reasoningEffort;
    const label = canvasTrigger ? effort ? `推理 · ${effortLabels[effort as ReasoningEffort] ?? effort}` : "模型设置" : triggerLabel;
    const statuses = { running: "进行中", completed: "已完成", failed: "失败" };
    return (
        <Popover onOpenChange={onOpenChange}>
            <PopoverTrigger asChild>
                <Button ref={setTrigger} type="button" variant="ghost" size={label ? "sm" : "icon-sm"}
                    className={canvasTrigger ? "h-8 w-full min-w-0 justify-start rounded-full px-2.5" : triggerClassName ?? "agent-panel-action"}
                    style={canvasTrigger ? { background: theme.node.fill, color: theme.node.text } : undefined}
                    aria-label="助手模型设置" title={native ? "Codex 模型与运行信息" : "上下文、思考强度与联网搜索"} disabled={!native && !settings}>
                    <Settings2 className={canvasTrigger ? "size-3.5" : "size-4"} />
                    {label && <span className="truncate">{label}</span>}
                </Button>
            </PopoverTrigger>
            {open && (native || settings) && <PopoverContent ref={setPopup} container={container} side="top" align="start" sideOffset={4} onOpenAutoFocus={(event) => {
                if (!document.activeElement?.matches(":focus-visible")) event.preventDefault();
            }} onCloseAutoFocus={container ? event => {
                event.preventDefault();
                trigger?.focus({ preventScroll: true });
            } : undefined} onEscapeKeyDown={finishNumberEdit} onPointerDownOutside={finishNumberEdit} aria-label="助手模型设置" data-canvas-shortcuts-ignore
                className="agent-settings-card generation-workspace-controls workbench-dialog space-y-3" style={{ color: theme.node.text, background: theme.node.panel, borderColor: theme.node.stroke }}>
                {native ? <dl className="space-y-2 text-sm">
                    <div className="flex justify-between gap-2"><dt>引擎</dt><dd>Codex</dd></div>
                    {native.model && <div className="flex justify-between gap-2"><dt>模型</dt><dd className="min-w-0 truncate" title={native.model}>{native.model}</dd></div>}
                    {snapshot?.usage.contextWindow && <div className="flex justify-between gap-2"><dt>模型上下文容量</dt><dd>{snapshot.usage.contextWindow.toLocaleString()}</dd></div>}
                </dl> : <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                        <label htmlFor={contextId} className="text-sm">上下文上限</label>
                        <div className="flex gap-1">
                            <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => update({ contextWindow: 200000 })}>200k</Button>
                            <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={() => update({ contextWindow: 1000000 })}>1m</Button>
                        </div>
                    </div>
                    <ContextWindowInput id={contextId} value={settings?.contextWindow} disabled={busy} onChange={(contextWindow) => update({ contextWindow })} />
                </div>}
                {(!native || effort) && <div className="flex items-center justify-between gap-3">
                    <label htmlFor={effortId} className="text-sm">思考强度</label>
                    <Select disabled={busy} value={effort ?? "auto"} onValueChange={(value) => update({ reasoningEffort: value as ReasoningEffort })}>
                        <SelectTrigger id={effortId} className="agent-settings-field w-32"><SelectValue /></SelectTrigger>
                        <SelectContent container={container ? popup : undefined} position="popper" align="start" data-canvas-shortcuts-ignore className="agent-settings-options workbench-dialog">
                            {efforts.map((value) => <SelectItem key={value} value={value}>{effortLabels[value]}</SelectItem>)}
                        </SelectContent>
                    </Select>
                </div>}
                {permission}
                {native ? <>
                    {snapshot?.search && <p className="text-sm">搜索：{statuses[snapshot.search.status]}</p>}
                    {snapshot?.compaction && <p className="text-sm">上下文压缩：{statuses[snapshot.compaction.status]}</p>}
                </> : settings && <>
                <label className="flex items-center justify-between gap-3 text-sm">
                    联网搜索
                    <Switch size="sm" aria-label="联网搜索" checked={settings.webSearch ?? false} disabled={busy || settings.webSearch === undefined} onCheckedChange={(webSearch) => update({ webSearch })} />
                </label>
                <div className="flex items-center justify-between gap-3">
                    <label className="flex items-center gap-2 text-sm">
                        自动压缩
                        <Switch size="sm" aria-label="自动压缩" checked={Boolean(settings?.contextWindow) && settings?.autoCompact !== false} disabled={busy || !settings?.contextWindow} onCheckedChange={(autoCompact) => update({ autoCompact })} />
                    </label>
                    <PopoverPrimitive.Close asChild>
                        <Button type="button" variant="ghost" size="xs" disabled={busy || !canCompact} onClick={onCompact}>立即压缩</Button>
                    </PopoverPrimitive.Close>
                </div>
                {compactDisabledReason && !canCompact && <p className="m-0 text-xs text-muted-foreground">{compactDisabledReason}</p>}
                </>}
                {settingsError && <p role="alert" className="m-0 text-xs text-destructive">{settingsError}</p>}
                {children}
            </PopoverContent>}
        </Popover>
    );
}

function ContextWindowInput({ id, value, disabled, onChange }: { id: string; value?: number; disabled: boolean; onChange: (value: number | undefined) => void }) {
    const [draft, setDraft] = useState<string | null>(null);
    const commit = (input: HTMLInputElement) => {
        if (draft === null) return;
        const next = input.valueAsNumber;
        if (!input.validity.badInput && input.value === "") onChange(undefined);
        else if (Number.isSafeInteger(next) && next > 0 && next !== value) onChange(next);
        setDraft(null);
    };
    return <div className="agent-settings-field flex items-center gap-1">
        <Input id={id} type="number" min={1} step={1} value={draft ?? value ?? ""} placeholder="未设置" disabled={disabled}
            onChange={event => setDraft(event.currentTarget.value)}
            onBlur={event => commit(event.currentTarget)} onKeyDown={event => {
                if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
            }} />
        <span>Token</span>
    </div>;
}
