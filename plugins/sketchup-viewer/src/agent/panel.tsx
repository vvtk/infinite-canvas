import { ChevronDown, History, ImagePlus, MessageSquare, PanelRightClose, Plus, Trash2, Upload, Wrench } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type Ref } from "react";
import type { CanvasInlinePanel, CanvasTheme } from "@infinite-canvas/plugin-sdk";
import { AgentComposer, AgentEmptyChat, AgentEmptyHistory, AgentHistoryRow, AgentPanelAction, AgentPanelTabs, AgentResizeHandle, AgentSend, AgentUsageBar, agentComposerModel, agentComposerToolbar, agentHistoryList } from "@infinite-canvas/plugin-sdk/ui/agent-panel";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@infinite-canvas/plugin-sdk/ui/collapsible";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { ModelPickerControl, modelOptionDisplay } from "@infinite-canvas/plugin-sdk/ui/model-picker";
import { NodeAgentPrompt } from "@infinite-canvas/plugin-sdk/ui/node-agent-panel";
import { AgentModelSettingsPopover } from "@infinite-canvas/plugin-sdk/ui/agent-model-settings";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { savedAttachments } from "@infinite-canvas/plugin-sdk";
import { AttachmentCard, TextReferenceCard } from "@infinite-canvas/plugin-sdk/ui/agent-attachment";
import type { SketchupAgent } from "./use-sketchup-agent";
import { toolLabels, type SketchupToolTrace } from "./tool-trace";

const toolStatus = { running: "执行中", done: "完成", failed: "失败", stopped: "已停止" };
const tabs = [
    { value: "chat", label: "聊天", icon: <MessageSquare className="size-4" /> },
    { value: "history", label: "历史", icon: <History className="size-4" /> },
] as const;
const suggestions = ["生成一个 500 毫米宽的座椅并打开查看器", "概括当前模型和可见对象", "读取上游 DXF 的图层和实体统计", "把当前模型切换到前视图并打开材质显示"];
const dateFormat = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "medium" });

function errorText(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}
function renderAgentText(text: string) {
    const parts = text.split(/\[([^\]\r\n]+)\]\((https?:\/\/[^\s)]+)\)/g);
    return parts.map((part, index) => index % 3 === 0 ? part : index % 3 === 1
        ? <a key={index} className="underline underline-offset-2" href={parts[index + 1]} target="_blank" rel="noreferrer">{part}</a>
        : null);
}
function ToolCard({ call }: { call: SketchupToolTrace }) {
    return <Collapsible className="group rounded-md border border-border">
        <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring">
            <Wrench className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="flex-1 font-medium">{toolLabels[call.name as keyof typeof toolLabels] ?? call.name}</span>
            <span className={call.status === "failed" ? "text-destructive" : "text-muted-foreground"}>{toolStatus[call.status]}</span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground group-data-[state=open]:rotate-180" aria-hidden />
        </CollapsibleTrigger>
        <CollapsibleContent className="max-h-64 space-y-2 overflow-auto px-3 pb-3 text-xs">
            {Object.keys(call.input).length > 0 && <div><span className="text-muted-foreground">参数</span><pre className="m-0 whitespace-pre-wrap wrap-anywhere">{JSON.stringify(call.input, null, 2)}</pre></div>}
            {call.output && <div><span className="text-muted-foreground">结果</span><pre className="m-0 whitespace-pre-wrap wrap-anywhere">{JSON.stringify(call.output, null, 2)}</pre></div>}
        </CollapsibleContent>
    </Collapsible>;
}
export function SketchupAgentPanel({ agent, ready, theme, open, panelRef, onClose, onResizingChange, container, PromptInput }: {
    container?: HTMLElement | null;
    PromptInput?: CanvasInlinePanel["PromptInput"];
    agent: SketchupAgent; ready: boolean; theme: CanvasTheme; open: boolean; panelRef: Ref<HTMLElement>; onClose: () => void; onResizingChange: (resizing: boolean) => void;
}) {
    const [tab, setTab] = useState<"chat" | "history">("chat");
    const [width, setWidth] = useState(440);
    const end = useRef<HTMLDivElement>(null);
    const picker = useRef<HTMLInputElement>(null);
    const historyList = useRef<HTMLDivElement>(null);
    const focusHistory = useRef(false);
    const threadId = agent.history.active?.id;
    const busy = Boolean(agent.status);
    const modelOptions = new Map(agent.models.map(option => [option.value, modelOptionDisplay(option)] as const));
    const historyDisabled = agent.uploading || agent.history.saving || !agent.history.ready || Boolean(agent.history.error);
    const uploadDisabled = !ready || busy || agent.uploading;
    const referenceInput = (files: File[]) => { if (!uploadDisabled) void agent.addFiles(files); };

    useEffect(() => { if (agent.history.requested) setTab("chat"); }, [agent.history.requested?.key]);
    useEffect(() => {
        if (open && tab === "chat" && threadId) return agent.history.show?.(threadId);
    }, [open, tab, threadId, agent.history.show]);
    useEffect(() => { if (open && tab === "chat") end.current?.scrollIntoView({ block: "nearest" }); }, [open, tab, threadId, agent.turns.length, agent.status, agent.liveTurn, agent.compactNotice]);
    useEffect(() => {
        if (!focusHistory.current || agent.history.saving) return;
        focusHistory.current = false;
        if (document.activeElement !== document.body) return;
        const target = historyList.current?.querySelector<HTMLButtonElement>('button[aria-current="true"]') ?? historyList.current?.closest("aside")?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
        target?.focus();
    }, [agent.history.threads, agent.history.saving]);

    return <aside ref={panelRef} tabIndex={-1} hidden={!open} aria-label="SketchUp 专属 Agent" className={`${open ? "flex" : "hidden"} sketchup-agent relative min-h-0 min-w-0 flex-col outline-none`} style={{ "--sketchup-agent-width": `${width}px`, background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text } as CSSProperties}>
        <AgentResizeHandle className="sketchup-agent-resize" width={width} onResize={setWidth} onResizingChange={onResizingChange} />
        <AgentPanelTabs value={tab} items={tabs} theme={theme} onChange={setTab} right={<>
            <AgentPanelAction label="新对话" disabled={historyDisabled} onClick={async () => { if (await agent.selectChat(null)) setTab("chat"); }}><Plus className="size-4" /></AgentPanelAction>
            <AgentPanelAction label="收起面板" onClick={onClose}><PanelRightClose className="size-4" /></AgentPanelAction>
        </>} />
        {tab === "chat" && agent.task && <Collapsible defaultOpen key={threadId} className="mx-3 mt-2 shrink-0 rounded-md border border-border">
            <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring">
                <span className="min-w-0 flex-1 truncate font-medium" title={agent.task.goal}>{agent.task.goal}</span>
                <span className="shrink-0 text-muted-foreground" role="status">{agent.task.done ? "任务完成" : agent.task.paused ? "等待补充" : agent.task.running ? "执行中" : "任务进度"} · {Object.keys(agent.task.completed).length}/{agent.task.steps.length}</span>
                <ChevronDown className="size-3.5 shrink-0 text-muted-foreground group-data-[state=open]:rotate-180" aria-hidden />
            </CollapsibleTrigger>
            <CollapsibleContent className="sketchup-agent-steps space-y-2 px-3 pb-2 text-xs" role="region" aria-label="SketchUp 任务步骤" tabIndex={0}>
                <ol className="m-0 list-decimal space-y-2 pl-4">
                    {agent.task.steps.map(({ id, title, expected }) => {
                        const completed = Object.hasOwn(agent.task!.completed, id);
                        return <li key={id} className="wrap-anywhere">
                            <span className="font-medium">{title}</span>
                            <span className="ml-2 text-muted-foreground">{completed ? "已完成" : agent.task?.running === id ? "执行中" : "待执行"}</span>
                            <div className="text-muted-foreground">{expected}</div>
                            {completed && agent.task!.completed[id] !== "工具执行成功" && <div className="text-muted-foreground">{agent.task!.completed[id]}</div>}
                        </li>;
                    })}
                </ol>
                {agent.task.reason && <p className="m-0 wrap-anywhere text-muted-foreground" role="status">{agent.task.reason}</p>}
                {!busy && !agent.task.done && <div className="flex flex-wrap gap-2">
                    {agent.task.retry && <Button type="button" size="xs" variant="outline" disabled={!ready || agent.history.saving} onClick={() => void agent.retryImport()}>重试导入</Button>}
                    {agent.task.retrySave && <Button type="button" size="xs" variant="outline" disabled={!ready} onClick={() => void agent.retrySave()}>重试保存</Button>}
                    {!agent.task.retrySave && (agent.task.reason || agent.task.retry) && <Button type="button" size="xs" variant="ghost" disabled={!ready || !agent.history.canSend || agent.history.saving} onClick={agent.continueTask}>继续任务</Button>}
                </div>}
            </CollapsibleContent>
        </Collapsible>}
        {tab === "history" ? <div ref={historyList} className={agentHistoryList}>
            {!agent.history.threads.length && <AgentEmptyHistory theme={theme} />}
            {agent.history.threads.map(thread => {
                const title = thread.turns[0]?.prompt ?? "新对话";
                return <AgentHistoryRow key={thread.id} title={title} date={[agent.history.status(thread.id), dateFormat.format(thread.updatedAt)].filter(Boolean).join(" · ")} theme={theme} selected={thread.id === threadId} disabled={historyDisabled} onSelect={async () => { if (await agent.selectChat(thread.id)) setTab("chat"); }}>
                    <Popover><PopoverTrigger asChild><Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label={`删除对话：${title}`} disabled={historyDisabled || agent.history.busy(thread.id)}><Trash2 className="size-3.5" /></Button></PopoverTrigger><PopoverContent container={container} side="top" role="alertdialog" aria-label="删除这段对话？" className="agent-history-confirm generation-workspace-controls workbench-dialog" onKeyDown={event => event.stopPropagation()}><strong className="font-semibold">删除这段对话？</strong><p className="mt-1 text-xs">模型和图纸内容会保留。</p><div className="mt-2 flex justify-end gap-2"><PopoverClose asChild><Button size="xs" variant="outline">取 消</Button></PopoverClose><PopoverClose asChild><Button size="xs" onClick={() => { focusHistory.current = true; void agent.removeChat(thread.id); }}>删 除</Button></PopoverClose></div></PopoverContent></Popover>
                </AgentHistoryRow>;
            })}
        </div> : <>
            {!agent.turns.length && !agent.status ? <div className="flex min-h-0 flex-1 overflow-y-auto"><div className="flex min-h-fit w-full flex-col"><AgentEmptyChat title="生成模型，或读取参考图和附件" prompts={suggestions} theme={theme} disabled={busy} onSelect={agent.setPrompt} /></div></div> : <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5 text-sm" aria-live="polite">
                {agent.turns.map(turn => {
                    const parts = turn.parts ?? (turn.id === agent.liveTurn?.id ? agent.liveTurn.parts : undefined);
                    const attachments = savedAttachments(turn);
                    return <div key={turn.id} className="space-y-2">
                        {attachments.length ? <div className="ml-auto flex max-w-[85%] flex-wrap justify-end gap-2">{attachments.map(attachment => <AttachmentCard key={attachment.id} attachment={attachment} images={agent.images} media={agent.media} readAttachmentFile={agent.readAttachmentFile} signal={agent.signal} />)}</div> : null}
                        <p className="ml-auto w-fit max-w-[85%] rounded-lg bg-secondary px-4 py-3 whitespace-pre-wrap wrap-anywhere leading-7 text-foreground">{turn.prompt}</p>
                        {parts ? parts.map((part, index) => part.kind === "tool" ? <ToolCard key={`tool:${part.call.id}`} call={part.call} /> : part.text.trim() && <div key={`text:${index}`} className="whitespace-pre-wrap wrap-anywhere leading-7">{renderAgentText(part.text)}</div>) : turn.result && <div className="whitespace-pre-wrap wrap-anywhere leading-7">{renderAgentText(turn.result.summary)}</div>}
                        {turn.error && <p className="m-0 wrap-anywhere px-1 text-destructive" role="alert">{turn.error}{turn.retryable && <Button type="button" size="xs" variant="ghost" className="ml-2" disabled={busy || agent.history.saving} onClick={() => agent.retry(turn)}>重试</Button>}</p>}
                    </div>;
                })}
                {agent.compactNotice && <p role="status" className="m-0 px-1 text-xs text-muted-foreground">{agent.compactNotice}</p>}
                {agent.status && <p className="m-0 px-1 text-xs text-muted-foreground" role="status">{agent.status}</p>}
                <div ref={end} />
            </div>}
        </>}
        {agent.history.error && <p className="px-3 pb-2 text-xs" role="alert" style={{ color: theme.node.muted }}>{agent.history.error}<Button type="button" size="xs" variant="ghost" disabled={agent.history.saving} onClick={() => void agent.history.retry()}>重试聊天记录</Button></p>}
        {tab === "chat" && <div className="shrink-0 px-3 pb-3">
            {agent.settingsError && <p role="alert" className="mb-2 text-xs text-destructive">{agent.settingsError}</p>}
            {(agent.referenceError || agent.uploading) && <p role="status" className="mb-2 text-xs" style={{ color: theme.node.muted }}>{agent.uploading ? "正在添加附件…" : agent.referenceError}</p>}
            <AgentUsageBar showMissing theme={theme} usage={agent.usage} outputTokensPerSecond={agent.outputTokensPerSecond} contextTokens={agent.contextTokens} contextWindow={agent.contextWindow} />
            <AgentComposer theme={theme} onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }} onDrop={event => { if (!event.dataTransfer.files.length) return; event.preventDefault(); referenceInput(Array.from(event.dataTransfer.files)); }} onPaste={event => { const files = Array.from(event.clipboardData.files); if (!files.length) return; event.preventDefault(); referenceInput(files); }}>
                {(agent.references.length > 0 || agent.textReferences.length > 0) && <div className="mb-2 flex max-h-24 flex-wrap items-center gap-2 overflow-y-auto p-1">
                    {agent.references.map(reference => <AttachmentCard key={`${threadId ?? ""}:${reference.id}`} attachment={reference} images={agent.images} media={agent.media} readAttachmentFile={agent.readAttachmentFile} signal={agent.signal} disabled={busy} onRemove={() => agent.removeReference(reference)} />)}
                    {agent.textReferences.map(reference => <TextReferenceCard key={reference.id} reference={reference} disabled={busy} onRemove={() => agent.removeReferenceNode(reference.id)} />)}
                </div>}
                <NodeAgentPrompt Input={PromptInput} references={agent.promptReferences} signal={agent.signal} readOnly={busy || agent.history.saving || agent.missingSession} value={agent.prompt} onChange={agent.setPrompt} onSend={() => { if (ready && !busy && !agent.history.saving && agent.history.canSend && !agent.task?.retrySave) agent.submit(); }} />
                <div className={agentComposerToolbar}>
                    <input ref={picker} type="file" accept={agent.fileTypes} multiple hidden onChange={event => { referenceInput(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
                    <Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label="添加附件" title="添加附件，也可粘贴或拖入" disabled={uploadDisabled} onClick={() => picker.current?.click()}><Upload className="size-4" /></Button>
                    {agent.nativeLabel ? <span className="min-w-0 flex-1 truncate text-xs">{agent.nativeLabel}</span> : <>
                    <AgentModelSettingsPopover key={open ? agent.selectedModel : null} settings={agent.settings} theme={theme} open={open} busy={busy || agent.history.saving || agent.settingsSaving} canCompact={agent.canCompact} settingsError={agent.settingsError} compactDisabledReason="至少需要三轮有效对话，且聊天记录可用。" update={patch => void agent.updateSettings(patch)} onCompact={() => void agent.compact()}>{agent.model && <PopoverClose asChild><Button variant="ghost" size="sm" disabled={busy || agent.settingsSaving} onClick={() => agent.setModel("")}>跟随画布文本模型</Button></PopoverClose>}</AgentModelSettingsPopover>
                    <div className="min-w-0 flex-1"><ModelPickerControl className={agentComposerModel} disabled={busy || agent.settingsSaving || agent.modelLocked} value={agent.selectedModel} onChange={agent.setModel} options={[...modelOptions.keys()]} label={value => modelOptions.get(value)?.name ?? value} description={value => modelOptions.get(value)?.description ?? ""} /></div>
                    </>}
                    {agent.missingSession ? <Button size="sm" disabled={busy} onClick={agent.fromRecord}>基于此记录新建对话</Button> :
                    <AgentSend running={busy} disabled={!busy && (agent.history.saving || agent.settingsSaving || (!ready || !agent.history.canSend || agent.task?.retrySave || !agent.prompt.trim()))} onClick={busy ? agent.stop : agent.submit} />}
                </div>
            </AgentComposer>
        </div>}
    </aside>;
}
