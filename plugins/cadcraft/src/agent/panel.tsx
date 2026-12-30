import { messageDocuments } from "@infinite-canvas/plugin-sdk";
import { QueueBar, QueueSend, queueEscape, BranchSource, HistoryMenu } from "@infinite-canvas/plugin-sdk/ui/agent-queue";
import { Supplements } from "@infinite-canvas/plugin-sdk/ui/agent-process";
import { History, Upload, MessageSquare, PanelRightClose, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type Ref } from "react";
import { displayReferences, savedAttachments, type CanvasInlinePanel, type CanvasTheme } from "@infinite-canvas/plugin-sdk";
import { agentActivity } from "@infinite-canvas/plugin-sdk";
import { AgentNativeProgress, useAgentStatus, AgentComposer, AgentEmptyChat, AgentEmptyHistory, AgentHistoryRow, AgentPanelAction, AgentPanelTabs, AgentResizeHandle, AgentSend, AgentUsageBar, agentComposerToolbar, agentHistoryList } from "@infinite-canvas/plugin-sdk/ui/agent-panel";
import { NodeAgentTurn, useAgentFeed } from "@infinite-canvas/plugin-sdk/ui/agent-process";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { AttachmentCard, TextReferenceCard } from "@infinite-canvas/plugin-sdk/ui/agent-attachment";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { nodeAgentCommands, NodeAgentModelControls, NodeAgentPrompt } from "@infinite-canvas/plugin-sdk/ui/node-agent-panel";
import type { CadAgent } from "./use-cad-agent";
import { toolLabels } from "./tool-trace";

const tabs = [
    { value: "chat", label: "聊天", icon: <MessageSquare className="size-4" /> },
    { value: "history", label: "历史", icon: <History className="size-4" /> },
] as const;
const suggestions = ["概括当前图纸的主要内容和图层", "检查当前图纸中的尺寸和布局", "按我的尺寸要求绘制一个矩形"];
const dateFormat = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "medium" });
export function CadAgentPanel({ agent, ready, theme, open, panelRef, onClose, onResizingChange, container, PromptInput }: {
    container?: HTMLElement | null;
    PromptInput?: CanvasInlinePanel["PromptInput"];
    agent: CadAgent; ready: boolean; theme: CanvasTheme; open: boolean; panelRef: Ref<HTMLElement>; onClose: () => void; onResizingChange: (resizing: boolean) => void;
}) {
    const [tab, setTab] = useState<"chat" | "history">("chat");
    const [width, setWidth] = useState(440);
    const picker = useRef<HTMLInputElement>(null);
    const historyList = useRef<HTMLDivElement>(null);
    const focusHistory = useRef(false);
    const threadId = agent.history.active?.id;
    const questions = open && agent.history.questions;
    const feed = useAgentFeed(open && tab === "chat", threadId);
    const busy = Boolean(agent.status);
    const queue = agent.queue && (busy || agent.queue.items.length && !agent.taskProgress) ? agent.queue : undefined;
    const origin = agent.history.active?.origin;
    const activity = agentActivity(agent.snapshot);
    const { statusDialog, openStatus } = useAgentStatus(agent.history.selected, agent.snapshot, theme);
    const progress = agent.taskProgress;
    const settingsError = agent.agentSession.error || agent.settingsError;
    const modelPending = !agent.agentSession.session || agent.agentSession.unavailable || agent.settingsSaving;
    const canDeliver = progress?.retrySave || progress?.status === "delivery";
    const historyDisabled = agent.agentSession.saving || agent.uploading || agent.history.saving || !agent.history.ready || Boolean(agent.history.error);
    const uploadDisabled = !ready || busy && !queue || agent.uploading;
    const attachmentAccess = { images: agent.images, media: agent.media, readAttachmentFile: agent.readAttachmentFile, signal: agent.signal };
    const referenceInput = (files: File[]) => { if (!uploadDisabled) void agent.addFiles(files); };

    useEffect(() => { if (agent.history.requested) setTab("chat"); }, [agent.history.requested?.key]);
    useEffect(() => {
        if (open && tab === "chat" && threadId) return agent.history.show?.(threadId);
    }, [open, tab, threadId, agent.history.show]);
    useEffect(() => {
        if (!focusHistory.current || agent.history.saving) return;
        focusHistory.current = false;
        if (document.activeElement !== document.body) return;
        const target = historyList.current?.querySelector<HTMLButtonElement>('button[aria-current="true"]:enabled')
            ?? historyList.current?.closest("aside")?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
        target?.focus();
    }, [agent.history.threads, agent.history.saving]);

    return <aside ref={panelRef} tabIndex={-1} hidden={!open} aria-label="CAD 专属 Agent"
        className={`${open ? "flex" : "hidden"} cadcraft-agent relative min-h-0 min-w-0 flex-col outline-none`}
        style={{ "--cad-agent-width": `${width}px`, background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text } as CSSProperties}>
        <AgentResizeHandle className="cadcraft-agent-resize" width={width} onResize={setWidth} onResizingChange={onResizingChange} />
        <AgentPanelTabs value={tab} items={tabs} theme={theme} onChange={setTab} right={<>
            <AgentPanelAction label="新对话" disabled={historyDisabled} onClick={async () => { if (await agent.selectChat(null)) setTab("chat"); }}><Plus className="size-4" /></AgentPanelAction>
            <AgentPanelAction label="收起面板" onClick={onClose}><PanelRightClose className="size-4" /></AgentPanelAction>
        </>} />
        {tab === "history" ? <div ref={historyList} className={agentHistoryList}>
            {!agent.history.threads.length && <AgentEmptyHistory theme={theme} />}
            {agent.history.threads.map(thread => {
                const title = thread.title ?? thread.turns[0]?.prompt ?? "新对话";
                return <AgentHistoryRow key={thread.id} title={title} date={[agent.history.status(thread.id), dateFormat.format(thread.updatedAt)].filter(Boolean).join(" · ")} theme={theme}
                    selected={thread.id === threadId} disabled={historyDisabled} onSelect={async () => { if (await agent.selectChat(thread.id)) setTab("chat"); }}>
                    <Popover>
                        <PopoverTrigger asChild><Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label={`删除对话：${title}`} disabled={historyDisabled || agent.history.busy(thread.id)}><Trash2 className="size-3.5" /></Button></PopoverTrigger>
                        <PopoverContent container={container} side="top" role="alertdialog" aria-label="删除这段对话？" className="agent-history-confirm generation-workspace-controls workbench-dialog" onKeyDown={event => event.stopPropagation()}>
                            <strong className="font-semibold">删除这段对话？</strong>
                            <p className="mt-1 text-xs">图纸中的内容会保留。</p>
                            <div className="mt-2 flex justify-end gap-2">
                                <PopoverClose asChild><Button size="xs" variant="outline">取 消</Button></PopoverClose>
                                <PopoverClose asChild><Button size="xs" onClick={() => { focusHistory.current = true; void agent.removeChat(thread.id); }}>删 除</Button></PopoverClose>
                            </div>
                        </PopoverContent>
                    </Popover>
                </AgentHistoryRow>;
            })}
        </div> : <>
            {!agent.turns.length && !agent.status ? <div className="flex min-h-0 flex-1 overflow-y-auto">
                <div className="flex min-h-fit w-full flex-col"><AgentEmptyChat title="查看图纸，或描述要绘制的内容" prompts={suggestions} theme={theme} disabled={busy} onSelect={agent.setPrompt} /></div>
            </div> : <div {...feed} className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5 text-sm" aria-live="polite">
                <BranchSource origin={origin} open={origin && agent.history.threads.some(t => t.id === origin.sourceSessionId) ? () => void agent.selectChat(origin.sourceSessionId) : undefined}/>
                {agent.turns.map(turn => {
                    const parts = turn.parts ?? (turn.id === agent.liveTurn?.id ? agent.liveTurn.parts : undefined);
                    const attachments = [...savedAttachments(turn), ...messageDocuments(turn).map(doc => ({ ...doc, source: "upload" as const }))];
                    return <div key={turn.id} className="group/history relative space-y-2">
                        <HistoryMenu actions={agent.conversation.actions.get(turn.id)}/>
                        {attachments.length ? <div className="ml-auto flex max-w-[85%] flex-wrap justify-end gap-2">
                            {attachments.map((attachment, index) => <AttachmentCard key={`${attachment.id}:${index}`} attachment={attachment} {...attachmentAccess} />)}
                        </div> : null}
                        <p className="ml-auto w-fit max-w-[85%] rounded-lg bg-secondary px-4 py-3 whitespace-pre-wrap wrap-anywhere leading-7 text-foreground">{turn.delegated && <span className="mb-1 block text-xs text-muted-foreground">画布 Agent 委派</span>}{displayReferences(turn.prompt)}</p>
                        <Supplements items={turn.round?.supplements ?? (turn === agent.turns.at(-1) ? queue?.supplements : undefined)}
                            insert={text => agent.setPrompt(agent.prompt ? `${agent.prompt}\n${text}` : text)}/>
                        <NodeAgentTurn scope={agent.artifactScope} artifacts={turn.artifacts} round={turn.round} parts={parts ?? turn.tools?.map(call => ({ kind: "tool" as const, call }))} labels={toolLabels}
                            running={turn.id === agent.liveTurn?.id && !turn.round?.endedAt} summary={turn.result?.summary} />
                        {turn.error && !turn.delegated && !canDeliver && (turn.attachments?.length || turn.mentionDraft || displayReferences(turn.prompt) !== turn.prompt) && !agent.prompt && !agent.attachments.some(item => item.source === "upload") &&
                            <Button type="button" size="xs" variant="ghost" disabled={busy || agent.history.saving || agent.uploading || agent.missingSession} onClick={() => agent.restoreDraft(turn)}>恢复草稿重试</Button>}
                        {turn.error && <p className="m-0 wrap-anywhere px-1 text-destructive" role="alert">{turn.error}</p>}
                    </div>;
                })}
                {progress && <div className="space-y-1 border-l border-border pl-3 text-xs" aria-label="CAD 任务步骤">
                    <ol className="m-0 list-decimal space-y-1 pl-4">
                        {progress.steps.map((step, index) => <li key={step.id} aria-current={index === progress.completed ? "step" : undefined}
                            className={index === progress.completed ? "font-medium text-foreground" : "text-muted-foreground"}>
                            {step.title}{index < progress.completed && " · 已通过"}
                        </li>)}
                    </ol>
                    {progress.reason && <p className="m-0 text-muted-foreground">{progress.reason}</p>}
                </div>}
                {agent.compactNotice && <p role="status" className="m-0 px-1 text-xs text-muted-foreground">{agent.compactNotice}</p>}
                {!busy && agent.agentSession.session?.codex && agent.turns.at(-1)?.round && !agent.turns.at(-1)?.round?.endedAt &&
                    <p role="status" className="text-sm text-muted-foreground">上次任务已中断，请重新发送消息。</p>}
                <AgentNativeProgress snapshot={agent.snapshot} />
                {questions ? questions.waiting : activity ? <p role="status" className="m-0 truncate px-1 text-xs text-muted-foreground">{activity}</p> : agent.status && (!agent.liveTurn?.parts.length || /保存|交付|排队|压缩/.test(agent.status)) && <p className="m-0 px-1 text-xs text-muted-foreground" role="status">{agent.status}</p>}
            </div>}
        </>}
        {agent.history.error && <p className="px-3 pb-2 text-xs" role="alert" style={{ color: theme.node.muted }}>
            {agent.history.error}<Button type="button" size="xs" variant="ghost" disabled={agent.history.saving} onClick={() => void agent.history.retry()}>重试聊天记录</Button>
        </p>}
        {tab === "chat" && questions ? <div className="flex min-h-0 max-h-[75%] flex-col px-3 pb-3">{questions.card}</div> : tab === "chat" && <div className="shrink-0 px-3 pb-3">
            {settingsError && <p role="alert" className="mb-2 text-xs text-destructive">{settingsError}</p>}
            {(agent.referenceError || agent.uploading) && <p role="status" className="mb-2 text-xs" style={{ color: theme.node.muted }}>{agent.uploading ? "正在添加附件…" : agent.referenceError}</p>}
            {agent.taskProgress && agent.taskProgress.status !== "running" && !busy && <div className="mb-2 flex gap-1">
                <Button type="button" size="xs" variant="outline" onClick={agent.continueTask} disabled={!ready || !agent.history.canSend || agent.history.saving || agent.uploading || (!canDeliver && modelPending)}>
                    {agent.taskProgress.retrySave ? "重试保存" : agent.taskProgress.status === "delivery" ? "重试交付" : "继续任务"}
                </Button>
                <Button type="button" size="xs" variant="ghost" onClick={agent.invalidateTask}>结束任务</Button>
            </div>}
            {statusDialog}
            <AgentUsageBar theme={theme} snapshot={agent.snapshot} onOpen={openStatus} />
            <AgentComposer theme={theme} onKeyDown={e => queueEscape(e, queue)}
                onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
                onDrop={event => {
                    if (!event.dataTransfer.files.length) return;
                    event.preventDefault();
                    referenceInput(Array.from(event.dataTransfer.files));
                }}
                onPaste={event => {
                    const files = Array.from(event.clipboardData.files);
                    if (!files.length) return;
                    event.preventDefault();
                    referenceInput(files);
                }}>
                {(agent.attachments.length > 0 || agent.textReferences.length > 0) && <div className="mb-2 flex max-h-24 flex-wrap items-center gap-2 overflow-y-auto p-1">
                    {agent.attachments.map(attachment => <AttachmentCard key={attachment.id} attachment={attachment} {...attachmentAccess} disabled={busy && !queue} onRemove={() => agent.removeAttachment(attachment)} />)}
                    {agent.textReferences.map(reference => <TextReferenceCard key={reference.id} reference={reference} disabled={busy && !queue} onRemove={() => agent.removeReferenceNode(reference.id)} />)}
                </div>}
                <QueueBar queue={agent.queue} theme={theme}/>
                <NodeAgentPrompt commands={nodeAgentCommands(agent, () => setTab("history"))} Input={PromptInput} references={agent.promptReferences} signal={agent.signal} readOnly={busy && !queue || agent.history.saving || agent.missingSession} value={agent.prompt} onChange={agent.setPrompt} onSend={() => { if (queue) return queue.submit();
                    if (!ready || busy || agent.history.saving || !agent.history.canSend) return;
                    if (agent.taskProgress) agent.continueTask(); else agent.submit();
                }} />
                <div className={agentComposerToolbar}>
                    <input ref={picker} type="file" accept={agent.fileTypes} multiple hidden onChange={event => { referenceInput(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
                    <Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label="添加附件" title="添加附件，也可粘贴或拖入" disabled={uploadDisabled} onClick={() => picker.current?.click()}><Upload className="size-4" /></Button>
                    {open && <NodeAgentModelControls key={agent.history.selected} agent={agent} theme={theme} container={container} busy={busy || agent.history.saving} />}
                    {queue && (agent.prompt || agent.attachments.length > 0) && <QueueSend queue={queue}/>}
                    {agent.missingSession ? <Button size="sm" disabled={busy} onClick={agent.fromRecord}>基于此记录新建对话</Button> :
                    (!queue || busy) && <AgentSend running={busy} disabled={!busy && (agent.history.saving || (!canDeliver && modelPending) || (!ready || !agent.history.canSend || (!agent.taskProgress && (!agent.prompt.trim() && !agent.attachments.length))))} onClick={busy ? agent.stop : agent.taskProgress ? agent.continueTask : agent.submit} />}
                </div>
            </AgentComposer>
        </div>}
    </aside>;
}
