import { FileText, History, Image, ImagePlus, MessageSquare, PanelRightClose, Plus, Settings2, Trash2, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties, type Ref } from "react";
import type { CanvasTheme } from "@infinite-canvas/plugin-sdk";
import { AgentComposer, AgentEmptyChat, AgentEmptyHistory, AgentHistoryRow, AgentPanelAction, AgentPanelTabs, AgentPrompt, AgentResizeHandle, AgentSend, agentComposerModel, agentComposerToolbar, agentHistoryList } from "@infinite-canvas/plugin-sdk/ui/agent-panel";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { ModelPickerControl, modelOptionDisplay } from "@infinite-canvas/plugin-sdk/ui/model-picker";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import type { CadAgent } from "./use-cad-agent";
import type { CadPlan } from "./task";

const tabs = [
    { value: "chat", label: "聊天", icon: <MessageSquare className="size-4" /> },
    { value: "history", label: "历史", icon: <History className="size-4" /> },
] as const;
const suggestions = ["概括当前图纸的主要内容和图层", "检查当前图纸中的尺寸和布局", "按我的尺寸要求绘制一个矩形"];
const dateFormat = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "medium" });
const effortOptions = [
    { value: "default", label: "使用当前设置" },
    { value: "auto", label: "自动" },
    { value: "low", label: "低" },
    { value: "medium", label: "中" },
    { value: "high", label: "高" },
] as const;

function actionLabel(action: CadPlan["actions"][number]) {
    switch (action.command) {
        case "line": return `画线 ${action.params.points.map(point => `(${point.join(", ")})`).join(" → ")}`;
        case "circle": return `画圆 (${action.params.center.join(", ")})，半径 ${action.params.radius}`;
        case "rectang": return `画矩形 (${action.params.p1.join(", ")}) → (${action.params.p2.join(", ")})`;
        case "save": return "保存 DXF 和缩略图到当前节点";
        case "export": return `导出 ${action.format.toUpperCase()}`;
    }
}

export function CadAgentPanel({ agent, ready, theme, open, panelRef, onClose, onResizingChange }: {
    agent: CadAgent; ready: boolean; theme: CanvasTheme; open: boolean; panelRef: Ref<HTMLElement>; onClose: () => void; onResizingChange: (resizing: boolean) => void;
}) {
    const [tab, setTab] = useState<"chat" | "history">("chat");
    const [width, setWidth] = useState(440);
    const end = useRef<HTMLDivElement>(null);
    const picker = useRef<HTMLInputElement>(null);
    const historyList = useRef<HTMLDivElement>(null);
    const focusHistory = useRef(false);
    const effortId = useId();
    const threadId = agent.history.active?.id;
    const busy = Boolean(agent.status);
    const modelOptions = new Map(agent.models.map(option => [option.value, modelOptionDisplay(option)] as const));
    const historyDisabled = busy || agent.history.saving || !agent.history.ready || Boolean(agent.history.error);
    const uploadDisabled = !ready || busy || agent.uploading;
    const referenceInput = (files: File[]) => { if (!uploadDisabled) void agent.addFiles(files); };

    useEffect(() => { if (busy) setTab("chat"); }, [busy]);
    useEffect(() => {
        if (open && tab === "chat") end.current?.scrollIntoView({ block: "nearest" });
    }, [open, tab, threadId, agent.turns.length, agent.status, agent.approval, agent.liveText]);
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
                const title = thread.turns[0].prompt;
                return <AgentHistoryRow key={thread.id} title={title} date={dateFormat.format(thread.updatedAt)} theme={theme}
                    selected={thread.id === threadId} disabled={historyDisabled} onSelect={async () => { if (await agent.selectChat(thread.id)) setTab("chat"); }}>
                    <Popover>
                        <PopoverTrigger asChild><Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label={`删除对话：${title}`} disabled={historyDisabled}><Trash2 className="size-3.5" /></Button></PopoverTrigger>
                        <PopoverContent side="top" role="alertdialog" aria-label="删除这段对话？" className="agent-history-confirm generation-workspace-controls workbench-dialog" onKeyDown={event => event.stopPropagation()}>
                            <strong className="font-semibold">删除这段对话？</strong>
                            <p className="mt-1 text-xs">图纸中的内容会保留。</p>
                            <div className="mt-2 flex justify-end gap-2">
                                <PopoverClose asChild><Button size="xs" variant="outline">取 消</Button></PopoverClose>
                                <PopoverClose asChild><Button size="xs" onClick={() => { focusHistory.current = true; void agent.history.remove(thread.id); }}>删 除</Button></PopoverClose>
                            </div>
                        </PopoverContent>
                    </Popover>
                </AgentHistoryRow>;
            })}
        </div> : <>
            {!agent.turns.length ? <div className="flex min-h-0 flex-1 overflow-y-auto">
                <div className="flex min-h-fit w-full flex-col"><AgentEmptyChat title="查看图纸，或描述要绘制的内容" prompts={suggestions} theme={theme} disabled={busy} onSelect={agent.setPrompt} /></div>
            </div> : <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5 text-sm" aria-live="polite">
                {agent.turns.map(turn => <div key={turn.id} className="space-y-2">
                    <p className="ml-auto w-fit max-w-[85%] rounded-lg bg-secondary px-4 py-3 whitespace-pre-wrap wrap-anywhere leading-7 text-foreground">{turn.delegated && <span className="mb-1 block text-xs text-muted-foreground">画布 Agent 委派</span>}{turn.prompt}</p>
                    {turn.result && <div className="whitespace-pre-wrap wrap-anywhere leading-7">{turn.result.summary}
                        {turn.result.completed > 0 && <p className="mb-0 mt-1 text-xs text-muted-foreground">已完成 {turn.result.completed} 项操作</p>}
                    </div>}
                    {turn.error && <p className="m-0 wrap-anywhere px-1 text-destructive" role="alert">{turn.error}</p>}
                </div>)}
                {agent.liveText && <div className="whitespace-pre-wrap wrap-anywhere leading-7">{agent.liveText}</div>}
                {agent.approval && <section className="space-y-2 rounded-lg border border-border p-3" aria-label="确认 CAD 操作">
                    <p className="m-0 whitespace-pre-wrap wrap-anywhere">{agent.approval.plan.summary}</p>
                    <ol className="m-0 list-decimal space-y-1 break-words pl-5 text-xs">{agent.approval.plan.actions.map((action, index) => <li key={index}>{actionLabel(action)}</li>)}</ol>
                    <div className="flex flex-wrap justify-end gap-1">
                        <Button variant="ghost" size="sm" onClick={() => agent.approval?.settle(false)}>拒绝</Button>
                        <Button size="sm" onClick={() => agent.approval?.settle(true)}>确认执行</Button>
                    </div>
                </section>}
                {agent.status && !agent.approval && <p className="m-0 px-1 text-xs text-muted-foreground" role="status">{agent.status}</p>}
                <div ref={end} />
            </div>}
        </>}
        {agent.history.error && <p className="px-3 pb-2 text-xs" role="alert" style={{ color: theme.node.muted }}>
            {agent.history.error}<Button type="button" size="xs" variant="ghost" disabled={agent.history.saving} onClick={() => void agent.history.retry()}>重试聊天记录</Button>
        </p>}
        {tab === "chat" && <div className="shrink-0 px-3 pb-3">
            {(agent.referenceError || agent.uploading) && <p role="status" className="mb-2 text-xs" style={{ color: theme.node.muted }}>{agent.uploading ? "正在添加图片…" : agent.referenceError}</p>}
            <AgentComposer theme={theme}
                onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
                onDrop={event => {
                    if (!event.dataTransfer.files.length) return;
                    event.preventDefault();
                    referenceInput(Array.from(event.dataTransfer.files));
                }}
                onPaste={event => {
                    const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith("image/"));
                    if (!files.length) return;
                    event.preventDefault();
                    referenceInput(files);
                }}>
                {agent.references.length > 0 && <div className="mb-2 flex max-h-24 flex-wrap items-center gap-2 overflow-y-auto p-1">
                    {agent.references.map(reference => <div key={reference.id} className="relative" title={reference.text ?? reference.name}>
                        {reference.preview ? <>
                            <Dialog>
                                <DialogTrigger asChild><button type="button" className="block size-12 overflow-hidden rounded-lg" aria-label={`预览参考图：${reference.name}`}><img className="size-full object-cover" src={reference.preview} alt="" /></button></DialogTrigger>
                                <DialogContent aria-describedby={undefined} onKeyDown={event => event.stopPropagation()}>
                                    <DialogTitle className="truncate pr-8">{reference.name}</DialogTitle>
                                    <img className="mx-auto max-h-[70dvh] object-contain" src={reference.preview} alt={reference.name} />
                                </DialogContent>
                            </Dialog>
                            <button type="button" disabled={busy} className="absolute -top-1 -right-1 rounded-full p-0.5" style={{ background: theme.toolbar.panel }} aria-label={`移除参考图：${reference.name}`} onClick={() => agent.removeUpload(reference)}><X className="size-3.5" /></button>
                        </> : <span className="flex max-w-40 items-center gap-1 rounded-md border px-1.5 py-1 text-xs" style={{ borderColor: theme.node.stroke }}>
                            {reference.image ? <Image className="size-3.5 shrink-0" /> : <FileText className="size-3.5 shrink-0" />}<span className="truncate">{reference.name}</span>
                        </span>}
                    </div>)}
                </div>}
                <AgentPrompt value={agent.prompt} onChange={event => agent.setPrompt(event.target.value)} onSend={agent.submit} />
                <div className={agentComposerToolbar}>
                    <input ref={picker} type="file" accept="image/*" multiple hidden onChange={event => { referenceInput(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
                    <Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label="添加参考图" title="添加参考图，也可粘贴或拖入" disabled={uploadDisabled} onClick={() => picker.current?.click()}><ImagePlus className="size-4" /></Button>
                    <Popover>
                        <PopoverTrigger asChild><Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label="助手模型设置" title="思考强度" disabled={busy || (!agent.models.length && !agent.model)}><Settings2 className="size-4" /></Button></PopoverTrigger>
                        <PopoverContent side="top" align="start" aria-label="助手模型设置" className="agent-settings-card generation-workspace-controls workbench-dialog" onKeyDown={event => event.stopPropagation()}>
                            <div className="flex items-center justify-between gap-3">
                                <label htmlFor={effortId} className="text-sm">思考强度</label>
                                <Select value={agent.reasoningEffort ?? "default"} onValueChange={value => {
                                    const option = effortOptions.find(option => option.value === value);
                                    agent.setReasoningEffort(option?.value === "default" ? undefined : option?.value);
                                }}>
                                    <SelectTrigger id={effortId} className="agent-settings-field w-32"><SelectValue /></SelectTrigger>
                                    <SelectContent position="popper" align="start" className="agent-settings-options workbench-dialog">{effortOptions.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                                </Select>
                            </div>
                            {agent.model && <PopoverClose asChild>
                                <Button variant="ghost" size="sm" onClick={() => agent.setModel("")}>跟随画布文本模型</Button>
                            </PopoverClose>}
                        </PopoverContent>
                    </Popover>
                    <div className="min-w-0 flex-1"><ModelPickerControl className={agentComposerModel} disabled={busy} value={agent.selectedModel} onChange={agent.setModel}
                        options={[...modelOptions.keys()]} label={value => modelOptions.get(value)?.name ?? value} description={value => modelOptions.get(value)?.description ?? ""} /></div>
                    <AgentSend running={busy && !agent.history.saving} disabled={agent.history.saving || (!busy && (!ready || !agent.history.ready || !!agent.history.error || !agent.prompt.trim()))} onClick={busy ? agent.stop : agent.submit} />
                </div>
            </AgentComposer>
        </div>}
    </aside>;
}
