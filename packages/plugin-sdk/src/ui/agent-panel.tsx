import { useRef, type ComponentProps, type PointerEvent, type ReactNode } from "react";
import { ArrowDownLeft, ArrowUp, ArrowUpRight, ChartPie, Gauge, Square } from "lucide-react";
import type { getAgentUsage } from "../agent-usage";
import type { CanvasTheme } from "../types";
import { Button } from "./button";
import { Textarea } from "./textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";

export function AgentPanelTabs<T extends string>({ value, items, theme, right, onChange }: { value: T; items: readonly { value: T; label: string; icon: ReactNode }[]; theme: CanvasTheme; right?: ReactNode; onChange: (value: T) => void }) {
    return (
        <div className="shrink-0 border-b px-2" style={{ borderColor: theme.node.stroke }}>
            <div className="flex h-12 items-center gap-1">
                <nav className="flex min-w-0 flex-1 items-center justify-center gap-3 text-sm" role="tablist" aria-label="Agent 内容">
                    {items.map((item) => (
                        <button key={item.value} type="button" role="tab" aria-label={item.label} aria-selected={value === item.value} className={`inline-flex h-12 min-w-8 shrink-0 items-center justify-center gap-1.5 border-b-2 px-1.5 transition ${value === item.value ? "font-medium" : "font-normal"}`} style={{ borderColor: value === item.value ? theme.node.text : "transparent", color: value === item.value ? theme.node.text : theme.node.muted }} onClick={() => onChange(item.value)}>
                            {item.icon}
                            <span>{item.label}</span>
                        </button>
                    ))}
                </nav>
                {right ? <div className="flex shrink-0 items-center gap-1">{right}</div> : null}
            </div>
        </div>
    );
}

export function AgentPanelAction({ label, tooltip = true, children, ...props }: ComponentProps<typeof Button> & { label: string; tooltip?: boolean }) {
    return <TooltipProvider delayDuration={100}><Tooltip>
        <TooltipTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label={label} {...props}>{children}</Button>
        </TooltipTrigger>
        {tooltip && <TooltipContent className="agent-panel-tip" sideOffset={2}>{label}</TooltipContent>}
    </Tooltip></TooltipProvider>;
}

export function AgentResizeHandle({ width, onResize, onResizingChange, className = "" }: { width: number; onResize: (width: number) => void; onResizingChange?: (resizing: boolean) => void; className?: string }) {
    const drag = useRef<{ id: number; x: number; width: number } | null>(null);
    const finish = (event: PointerEvent<HTMLButtonElement>) => {
        if (drag.current?.id !== event.pointerId) return;
        drag.current = null;
        onResizingChange?.(false);
    };
    const resize = (value: number) => onResize(Math.min(760, Math.max(360, value)));
    return <button type="button" className={`absolute inset-y-0 left-0 z-40 w-4 -translate-x-1/2 cursor-col-resize touch-none ${className}`} aria-label="调整右侧面板宽度"
        onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { id: event.pointerId, x: event.clientX, width: event.currentTarget.parentElement?.clientWidth ?? width };
            onResizingChange?.(true);
        }}
        onPointerMove={(event) => {
            const start = drag.current;
            if (start?.id === event.pointerId) resize(start.width + start.x - event.clientX);
        }} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
        onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            resize(width + (event.key === "ArrowLeft" ? 20 : -20));
        }} />;
}

export function AgentEmptyChat({ title, prompts, disabled, onSelect, theme }: { title: string; prompts: readonly string[]; disabled?: boolean; onSelect: (prompt: string) => void; theme: CanvasTheme }) {
    return <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-5 text-center">
        <h3 className="text-sm font-medium">{title}</h3>
        <div className="flex w-full flex-col gap-1.5">
            {prompts.map((text) => <Button key={text} type="button" variant="ghost" className="h-auto justify-center whitespace-normal rounded-xl px-3 py-2 text-center text-sm font-normal hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.muted }} disabled={disabled} onClick={() => onSelect(text)}>{text}</Button>)}
        </div>
    </div>;
}

export function AgentComposer({ theme, ...props }: ComponentProps<"div"> & { theme: CanvasTheme }) {
    return <div className="rounded-2xl border px-3 pb-2 pt-2" style={{ borderColor: theme.node.stroke }} {...props} />;
}

export function AgentPrompt({ onSend, onKeyDown, ...props }: ComponentProps<"textarea"> & { onSend: () => void }) {
    return <Textarea className="agent-chat-input" rows={3} placeholder="告诉我你想做什么…" aria-label="聊天内容" {...props} onKeyDown={(event) => {
        onKeyDown?.(event);
        if (!event.defaultPrevented && event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onSend();
        }
    }} />;
}

export function AgentSend({ running, label = running ? "停止回复" : "发送消息", ...props }: { running: boolean; label?: string; disabled?: boolean; onClick: () => void }) {
    return <Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label={label} {...props}>{running ? <Square className="size-4" /> : <ArrowUp className="size-4" />}</Button>;
}

export const agentComposerToolbar = "mt-2 flex items-center gap-2";
export const agentComposerModel = "!min-w-0 !border-0 !px-1 !shadow-none";

export function AgentHistoryRow({ title, date, selected, disabled, onSelect, status, children, theme }: { title: string; date: string; selected: boolean; disabled?: boolean; onSelect: () => void; status?: string; children: ReactNode; theme: CanvasTheme }) {
    return <div className="group flex items-center gap-1 rounded-lg px-2 hover:bg-black/5 dark:hover:bg-white/10" style={{ background: selected ? theme.toolbar.activeBg : undefined }}>
        <button type="button" disabled={disabled} aria-current={selected} className="min-w-0 flex-1 py-3 text-left disabled:opacity-50" onClick={onSelect}>
            <div className="truncate text-sm">{title}</div>
            <div className="mt-1 text-xs" style={{ color: theme.node.muted }}>{date}</div>
            {status && <div role="status" className="mt-1 text-xs">{status}</div>}
        </button>
        {children}
    </div>;
}

export const agentHistoryList = "min-h-0 flex-1 overflow-y-auto p-3";

export function AgentEmptyHistory({ theme }: { theme: CanvasTheme }) {
    return <div className="py-10 text-center text-sm" style={{ color: theme.node.muted }}>还没有聊天记录</div>;
}

const tokenCountFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export function AgentUsageBar({ usage, outputTokensPerSecond, contextTokens, contextWindow, theme }: {
    usage: ReturnType<typeof getAgentUsage>;
    outputTokensPerSecond?: number;
    contextTokens?: number;
    contextWindow?: number;
    theme: CanvasTheme;
}) {
    const usageFields = [
        { label: "输入", value: usage.inputTokens, icon: ArrowDownLeft, detail: ["输入总量（包含缓存命中）", usage.cacheReadTokens !== undefined ? `缓存命中：${usage.cacheReadTokens.toLocaleString("zh-CN")} Token` : null, usage.cacheHitRate !== undefined ? `缓存率：${usage.cacheHitRate.toFixed(1)}%` : null].filter(Boolean).join("\n") },
        { label: "输出", value: usage.outputTokens, icon: ArrowUpRight, detail: ["输出总量（包含思考）", usage.reasoningTokens !== undefined ? `思考：${usage.reasoningTokens.toLocaleString("zh-CN")} Token` : null].filter(Boolean).join("\n") },
    ];
    return usageFields.some(({ value }) => value !== undefined) || outputTokensPerSecond !== undefined || contextTokens !== undefined ? (
        <div className="mb-2 flex flex-nowrap items-center justify-center gap-3 whitespace-nowrap px-1 text-xs leading-5 tabular-nums" style={{ color: theme.node.muted }} role="group" aria-label="当前对话用量">
            {usageFields.map(({ label, value, icon: Icon, detail }) => value === undefined ? null : (
                <span key={label} className="inline-flex shrink-0 items-center gap-1" aria-label={label} title={`${label}：${value.toLocaleString("zh-CN")} Token\n${detail}`}>
                    <Icon className="size-3.5" aria-hidden="true" />
                    <span>{tokenCountFormat.format(value)}</span>
                </span>
            ))}
            {outputTokensPerSecond !== undefined ? (
                <span className="inline-flex shrink-0 items-center gap-1" aria-label="输出速度" title="最近一次模型请求每秒输出的 Token 数，包含思考；不计首个输出前的等待和工具执行耗时">
                    <Gauge className="size-3.5" aria-hidden="true" />
                    <span>{outputTokensPerSecond.toFixed(1)} TPS</span>
                </span>
            ) : null}
            {contextTokens !== undefined ? (
                <span className="inline-flex shrink-0 items-center gap-1" aria-label="上下文" title={`最近一次上下文：${contextTokens.toLocaleString("zh-CN")} Token${contextWindow ? ` / ${contextWindow.toLocaleString("zh-CN")} Token` : "（未设置上限）"}\n包含输入、输出、工具与思考，尚未计入新输入。`}>
                    <ChartPie className="size-3.5" aria-hidden="true" />
                    <span>{contextWindow ? `${(contextTokens / contextWindow * 100).toFixed(1)}%` : tokenCountFormat.format(contextTokens)}</span>
                </span>
            ) : null}
        </div>
    ) : null;
}
