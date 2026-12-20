import { useState, useRef, type ComponentProps, type PointerEvent, type ReactNode } from "react";
import { ArrowDownLeft, ArrowUp, ArrowUpRight, ChartPie, CheckCircle2, Circle, CircleDot, Gauge, Square, X } from "lucide-react";
import { getAgentUsage } from "../agent-usage";
import type { AgentRuntimeSnapshot, AgentTokenCounts, CanvasTheme } from "../types";
import { effortLabels } from "./agent-model-settings";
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
    return <div data-agent-composer className="rounded-2xl border px-3 pb-2 pt-2" style={{ borderColor: theme.node.stroke }} {...props} />;
}

export function AgentPrompt({ onSend, onKeyDown, ...props }: ComponentProps<"textarea"> & { onSend: () => void }) {
    return <Textarea className="agent-chat-input" rows={3} placeholder="告诉我你想做什么…" aria-label="聊天内容" {...props} onKeyDown={(event) => {
        onKeyDown?.(event);
        if (!event.defaultPrevented && event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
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

function contextPercent(used: number, capacity: number) {
    const percent = used / capacity * 100;
    return percent > 0 && percent < 0.1 ? "<0.1%" : `${percent.toFixed(1)}%`;
}

export function AgentUsageBar({ snapshot, usage = getAgentUsage([]), outputTokensPerSecond, contextTokens, contextWindow, theme, onOpen }: {
    snapshot?: AgentRuntimeSnapshot;
    onOpen?(): void;
    usage?: ReturnType<typeof getAgentUsage>;
    outputTokensPerSecond?: number;
    contextTokens?: number;
    contextWindow?: number;
    theme: CanvasTheme;
    showMissing?: boolean;
}) {
    if (snapshot) {
        const totals = snapshot.usage.sessionTotal;
        usage = getAgentUsage(totals ? [{ ...totals, cacheReadTokens: totals.cachedInputTokens, reasoningTokens: totals.reasoningOutputTokens }] : []);
        ({ outputTokensPerSecond, contextTokens, contextWindow } = snapshot.usage);
    }
    const tokens = (value?: number) => value === undefined ? undefined : tokenCountFormat.format(value);
    const full = (value: number) => value.toLocaleString("zh-CN");
    const fields = [
        { label: "输入", icon: ArrowDownLeft, display: tokens(usage.inputTokens), detail: usage.inputTokens === undefined ? undefined : [
            `累计输入：${full(usage.inputTokens)} Token（含缓存命中）`,
            usage.cacheReadTokens !== undefined && `缓存命中：${full(usage.cacheReadTokens)} Token`,
            usage.cacheHitRate !== undefined && `缓存率：${usage.cacheHitRate.toFixed(1)}%`,
        ].filter(Boolean).join("\n") },
        { label: "输出", icon: ArrowUpRight, display: tokens(usage.outputTokens), detail: usage.outputTokens === undefined ? undefined : [
            `累计输出：${full(usage.outputTokens)} Token（含思考）`,
            usage.reasoningTokens !== undefined && `思考：${full(usage.reasoningTokens)} Token`,
        ].filter(Boolean).join("\n") },
        { label: "上下文", icon: ChartPie, display: contextTokens !== undefined && contextWindow ? contextPercent(contextTokens, contextWindow) : tokens(contextTokens),
            detail: contextTokens === undefined ? undefined : `最近一次上下文：${full(contextTokens)} Token${contextWindow ? ` / ${full(contextWindow)} Token` : ""}\n包含输入、输出、工具与思考，尚未计入新输入。` },
        { label: "输出速度", icon: Gauge, display: outputTokensPerSecond === undefined ? undefined : `${outputTokensPerSecond.toFixed(1)} TPS`,
            detail: outputTokensPerSecond === undefined ? undefined : `最近一次模型请求：${full(outputTokensPerSecond)} Token/秒（含思考）` },
    ];
    if (fields.every(field => field.display === undefined)) return null;
    const Container = onOpen ? "button" : "div";
    return <Container type={onOpen ? "button" : undefined} onClick={onOpen} className="mb-2 flex w-full items-center [justify-content:safe_center] gap-x-2 overflow-x-auto whitespace-nowrap px-1 text-xs leading-5 tabular-nums" style={{ color: theme.node.muted }} aria-label="当前对话用量">
        {fields.map(({ label, icon: Icon, display, detail }) => display !== undefined && (
            <span key={label} className="inline-flex shrink-0 items-center gap-1" aria-label={label} title={detail ?? `${label}：暂无记录或模型未提供完整数据`}>
                <Icon className="size-3.5" aria-hidden="true" />
                <span>{display}</span>
            </span>
        ))}
    </Container>;
}

const stateLabels = { running: "进行中", completed: "已完成", failed: "失败" };
const actionLabels = { search: "搜索", openPage: "打开网页", findInPage: "页内查找", other: "网页操作" };
const goalLabels = { active: "执行中", paused: "已暂停", blocked: "遇到阻塞", complete: "已完成", usageLimited: "用量受限",
    budgetLimited: "预算已用完", interrupted: "已中断", pending: "待继续", waiting: "待确认" };
const tokenFields = { inputTokens: "输入", cachedInputTokens: "缓存命中", outputTokens: "输出", reasoningOutputTokens: "思考输出", totalTokens: "总计" } as const;
const number = (value?: number) => value?.toLocaleString("zh-CN");

export function AgentPlanSteps({ plan }: { plan: NonNullable<AgentRuntimeSnapshot["plan"]> }) {
    return <ol className="space-y-1.5">
        {plan.steps.map(({ title, status }, i) => {
            const Icon = status === "completed" ? CheckCircle2 : status === "in_progress" ? CircleDot : Circle;
            return <li key={i} className="flex items-start gap-2 text-sm leading-5">
                <Icon aria-label={status === "completed" ? "已完成" : status === "in_progress" ? "进行中" : "待执行"} className="mt-0.5 size-4 shrink-0" />
                <span className={status === "completed" ? "line-through opacity-60" : status === "in_progress" ? "font-medium" : "opacity-75"}>{title}</span>
            </li>;
        })}
    </ol>;
}

export function AgentNativeProgress({ snapshot }: { snapshot?: AgentRuntimeSnapshot }) {
    const plan = snapshot?.plan;
    if (snapshot?.draft) return <div className="my-2 max-h-56 overflow-y-auto whitespace-pre-wrap break-words text-sm" aria-label="正在拟定计划">{snapshot.draft}</div>;
    if (plan?.source !== "codex-native" || !plan.steps.length) return null;
    return <details className="my-2 text-sm [overflow-wrap:anywhere]" open={snapshot?.status === "运行中"}>
        <summary className="mb-2 cursor-pointer">任务规划 {plan.steps.filter(s => s.status === "completed").length}/{plan.steps.length} · Codex 原生</summary>
        {plan.explanation && <p className="mb-2 text-xs opacity-75">{plan.explanation}</p>}
        <AgentPlanSteps plan={plan} />
    </details>;
}

export function AgentStatusDetails({ snapshot }: { snapshot: AgentRuntimeSnapshot }) {
    const { config, usage, plan, search, compaction, goal, summary, retry, conversation } = snapshot;
    const native = config.engine === "codex";
    const row = (label: string, value?: ReactNode) => value != null && value !== "" && <div className="flex items-baseline justify-between gap-4 py-0.5">
        <dt className="shrink-0 opacity-70">{label}</dt><dd className="min-w-0 text-right [overflow-wrap:anywhere]">{value}</dd>
    </div>;
    const toggle = (value?: boolean) => value === undefined ? undefined : value ? "开启" : "关闭";
    const keys = (Object.keys(tokenFields) as (keyof AgentTokenCounts)[]).filter(key => usage.currentTurn?.[key] !== undefined || usage.sessionTotal?.[key] !== undefined);
    const current = keys.some(key => usage.currentTurn?.[key] !== undefined);
    const total = keys.some(key => usage.sessionTotal?.[key] !== undefined);
    return <div className="space-y-3 text-sm leading-5 tabular-nums [overflow-wrap:anywhere]">
        <dl><dt className="mb-1 font-medium">配置</dt>
            {row("引擎", native ? "Codex" : "系统 Agent")}{row("模型", config.model)}
            {row("思考强度", config.reasoningEffort && (effortLabels[config.reasoningEffort as keyof typeof effortLabels] ?? config.reasoningEffort))}
            {native ? row("模型上下文容量", number(usage.contextWindow)) : <>{row("上下文上限", number(config.configuredContextWindow))}
                {row("联网搜索", toggle(config.webSearch))}{row("自动压缩", toggle(config.autoCompact))}</>}
        </dl>
        <dl><dt className="mb-1 font-medium">运行</dt>
            {row("当前状态", snapshot.status)}{row("当前目标", goal?.status && goalLabels[goal.status])}
            {conversation && <>
                {native && row("立即补充", conversation.steer ? "可用" : "暂不可用")}
                {row("待发送消息", `${conversation.count} 条`)}
                {row("队列状态", conversation.count ? conversation.paused ? "已暂停" : "自动发送" : "空闲")}
                {row("对话来源", conversation.origin?.sourceTitle)}
                {conversation.origin && row("分支方式", conversation.origin.kind === "native" ? "Codex 原生分支" : "基于历史记录")}
            </>}
            {row("当前上下文", usage.contextTokens !== undefined ? `${number(usage.contextTokens)}${usage.contextWindow ? ` / ${number(usage.contextWindow)} (${contextPercent(usage.contextTokens, usage.contextWindow)})` : ""}` : undefined)}
            {row("输出速度", usage.outputTokensPerSecond !== undefined ? `${usage.outputTokensPerSecond.toFixed(1)} Token/秒` : undefined)}
            {row("上下文压缩", compaction && stateLabels[compaction.status])}{row("压缩错误", compaction?.message)}
            {row(search?.action ? actionLabels[search.action] : "搜索", search && stateLabels[search.status])}
            {row("查询", search?.query)}{row("结果数", number(search?.resultCount))}{row("搜索错误", search?.message)}
            {search?.urls?.map(url => <dd key={url}><a className="underline" target="_blank" rel="noreferrer" href={url}>{url}</a></dd>)}
            {row("重试", retry && (retry === "retrying" ? "正在重试" : "已恢复"))}
        </dl>
        {!!keys.length && <table className="w-full text-right text-xs"><thead><tr><th className="text-left">Token</th>{current && <th>当前轮</th>}{total && <th>会话累计</th>}</tr></thead>
            <tbody>{keys.map(key => <tr key={key}><th className="text-left font-normal opacity-75">{tokenFields[key]}</th>
                {current && <td>{number(usage.currentTurn?.[key])}</td>}{total && <td>{number(usage.sessionTotal?.[key])}</td>}</tr>)}</tbody></table>}
        {!!plan?.steps.length && <section><p className="mb-2 font-medium">任务规划 · {plan.source === "codex-native" ? "Codex 原生" : plan.source === "business" ? "业务工具" : "系统 Agent"}</p><AgentPlanSteps plan={plan} /></section>}
        {summary && <details><summary className="cursor-pointer">思考摘要</summary><p className="mt-2 whitespace-pre-wrap">{summary}</p></details>}
    </div>;
}

export function useAgentStatus(key: string, snapshot?: AgentRuntimeSnapshot, theme?: CanvasTheme) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [opened, setOpened] = useState(false);
    const openStatus = () => dialog.current?.showModal();
    const statusDialog = snapshot && <dialog key={key} ref={dialog} aria-label="会话状态" data-canvas-shortcuts-ignore data-canvas-no-zoom
        className="m-auto max-h-[80dvh] w-[min(360px,92vw)] overflow-y-auto overscroll-contain rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg backdrop:bg-transparent"
        style={{ color: theme?.node.text, background: theme?.node.panel, borderColor: theme?.node.stroke }}
        onClose={() => setOpened(false)} onWheel={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
        onKeyDown={e => e.stopPropagation()} onClick={e => {
            e.stopPropagation();
            if (e.target !== e.currentTarget) return;
            const box = e.currentTarget.getBoundingClientRect();
            if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) e.currentTarget.close();
        }}>
        <header className="mb-3 flex items-center justify-between font-medium">会话状态<Button variant="ghost" size="icon-xs" type="button" aria-label="关闭会话状态" onClick={() => dialog.current?.close()}><X /></Button></header>
        {opened && <AgentStatusDetails snapshot={snapshot} />}
    </dialog>;
    return { statusDialog, openStatus: snapshot ? () => { setOpened(true); openStatus(); } : undefined };
}
