import { useState, type KeyboardEvent } from "react";
import { DropdownMenu } from "radix-ui";
import { ChevronDown, ChevronUp, Pause, Play, Pencil, X } from "lucide-react";
import { displayReferences } from "@infinite-canvas/shared/agent-references";
import type { AgentQueueControls, CanvasTheme } from "../types";
import { AgentPanelAction } from "./agent-panel";
import { Button } from "./button";

export function queueEscape(event: KeyboardEvent, queue?: AgentQueueControls) {
    if (event.key !== "Escape" || !queue?.editing || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
    queue.edit();
}

export function QueueBar({ queue: q, theme }: { queue?: AgentQueueControls; theme?: CanvasTheme }) {
    if (!q?.items.length) return null;
    const first = q.items[0];
    const Icon = q.expanded ? ChevronUp : ChevronDown;
    return <div className="min-w-0 text-xs" style={{ color: theme?.node.muted }} onKeyDown={event => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); q.editing ? q.edit() : q.expand(false); }
    }}>
        <div className="flex items-center gap-1">
            <button type="button" aria-expanded={!!q.expanded} className="flex flex-1 min-w-0 items-center gap-2 py-1.5 text-left" onClick={() => q.expand(!q.expanded)}>
                <Icon className="size-3.5 shrink-0"/><span className="shrink-0">{q.paused ? "队列已暂停 · " : ""}待发送 {q.items.length} 条</span>
                <span className="truncate" title={q.reason}>{q.reason || displayReferences(first.draft.text)}</span>
            </button>
            {q.editing ? <Button type="button" size="xs" variant="ghost" onClick={() => q.edit()}>取消编辑</Button> :
                <AgentPanelAction label={q.paused ? "继续队列" : "暂停队列"} onClick={q.toggle}>{q.paused ? <Play/> : <Pause/>}</AgentPanelAction>}
        </div>
        {q.expanded && <ol className="max-h-[25vh] overflow-auto overscroll-contain thin-scrollbar" onWheel={e => e.stopPropagation()}>
            {q.items.map((item, i) => <li key={item.id} className="flex items-center gap-1 py-1">
                <div className="flex-1 min-w-0"><p className="truncate" title={displayReferences(item.draft.text)}>{i + 1}. {item.id === q.editing && "正在编辑 · "}{displayReferences(item.draft.text) || "附件"}</p>
                    <p className="truncate opacity-80">{item.selection.engine === "codex" ? item.selection.model : item.selection.textModel}{item.selection.engine === "codex" && (item.selection.mode === "plan" ? " · 计划" : item.selection.mode === "goal" ? " · 目标" : "")}{item.state === "dispatching" && " · 正在提交"}</p>
                    {item.error && <p role="alert">{item.error}</p>}
                </div>
                {!q.editing && item.state !== "dispatching" && <>
                    {item.state !== "unconfirmed" && <AgentPanelAction label="编辑待发送消息" onClick={() => q.edit(item.id)}><Pencil/></AgentPanelAction>}
                    <AgentPanelAction label="移除待发送消息" onClick={() => q.remove(item.id)}><X/></AgentPanelAction>
                </>}
            </li>)}
        </ol>}
    </div>;
}

export function QueueSend({ queue: q }: { queue?: AgentQueueControls }) {
    const [container, setContainer] = useState<HTMLDialogElement | null>(null);
    if (!q) return null;
    return <div className="flex shrink-0 items-center">
        <Button type="button" size="xs" variant="ghost" title={q.next && [q.next.model, q.next.effort].filter(Boolean).join(" · ")} onClick={q.submit}>{q.editing ? "保存修改" : q.next?.mode === "plan" ? "排队计划" : q.next?.mode === "goal" ? "排队目标" : "排队"}</Button>
        {q.steer && !q.editing && <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><Button ref={button => { if (button) setContainer(button.closest("dialog")); }} type="button" size="icon-sm" variant="ghost" aria-label="发送方式"><ChevronDown/></Button></DropdownMenu.Trigger>
            <DropdownMenu.Portal container={container}><DropdownMenu.Content side="top" align="end" className="z-[1200] rounded-lg border bg-popover p-1 text-popover-foreground shadow-md" onKeyDown={e => e.stopPropagation()}>
                {[["排队发送", "当前任务结束后执行", q.submit], ["立即补充", "发送给正在执行的任务", q.steer]].map(([title, note, action]) =>
                    <DropdownMenu.Item key={String(title)} className="rounded-md px-3 py-2 text-sm outline-none data-[highlighted]:bg-accent" onSelect={() => (action as () => void)()}>
                        {String(title)}<p className="text-xs text-muted-foreground">{String(note)}</p>
                    </DropdownMenu.Item>)}
            </DropdownMenu.Content></DropdownMenu.Portal>
        </DropdownMenu.Root>}
    </div>;
}

export type HistoryActions = { edit?(): void; editRecord?(): void; fork?(): void; record(): void; text?: string };
export function HistoryMenu({ actions }: { actions?: HistoryActions }) {
    const [container, setContainer] = useState<HTMLDialogElement | null>(null);
    if (!actions) return null;
    return <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild><Button ref={button => { if (button) setContainer(button.closest("dialog")); }} type="button" variant="ghost" size="xs" aria-label="消息操作" className="absolute right-0 top-full z-10 opacity-0 group-focus-within/history:opacity-100 group-hover/history:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"><ChevronDown/></Button></DropdownMenu.Trigger>
        <DropdownMenu.Portal container={container}><DropdownMenu.Content align="end" className="z-[1200] rounded-lg border bg-popover p-1 text-popover-foreground shadow-md" onKeyDown={e => e.stopPropagation()}>
            {([ ["复制消息", actions.text ? () => void navigator.clipboard.writeText(displayReferences(actions.text!)) : undefined],
                ["编辑并新建分支", actions.edit], ["基于记录编辑并新建对话", actions.editRecord], ["从此回合新建分支", actions.fork], ["基于此处记录新建对话", actions.record] ] as const).map(([label, run]) => run &&
                <DropdownMenu.Item key={label} onSelect={run} className="rounded-md px-3 py-2 text-sm outline-none data-[highlighted]:bg-accent">{label}</DropdownMenu.Item>)}
        </DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>;
}
export function BranchSource({ origin, open }: { origin?: import("@infinite-canvas/shared/agent-runtime").AgentBranchOrigin; open?: () => void }) {
    if (!origin) return null;
    return <div className="flex items-center gap-2 text-xs text-muted-foreground"><span className="truncate">{origin.kind === "native" ? "分支自" : "基于历史记录："}「{origin.sourceTitle}」</span>
        {open && <Button type="button" variant="ghost" size="xs" onClick={open}>查看原对话</Button>}</div>;
}
