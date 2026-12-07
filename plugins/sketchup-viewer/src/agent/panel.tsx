import { ChevronDown, FileText, History, Image, ImagePlus, MessageSquare, PanelRightClose, Plus, Trash2, Upload, Wrench, X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type Ref } from "react";
import type { CanvasTheme } from "@infinite-canvas/plugin-sdk";
import { AgentComposer, AgentEmptyChat, AgentEmptyHistory, AgentHistoryRow, AgentPanelAction, AgentPanelTabs, AgentPrompt, AgentResizeHandle, AgentSend, AgentUsageBar, agentComposerModel, agentComposerToolbar, agentHistoryList } from "@infinite-canvas/plugin-sdk/ui/agent-panel";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@infinite-canvas/plugin-sdk/ui/collapsible";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { ModelPickerControl, modelOptionDisplay } from "@infinite-canvas/plugin-sdk/ui/model-picker";
import { AgentModelSettingsPopover } from "@infinite-canvas/plugin-sdk/ui/agent-model-settings";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import type { AgentAttachment } from "./history";
import type { SketchupAgent } from "./use-sketchup-agent";
import { toolLabels, type SketchupToolTrace } from "./tool-trace";

const toolStatus = { running: "执行中", done: "完成", failed: "失败", stopped: "已停止" };
const tabs = [
    { value: "chat", label: "聊天", icon: <MessageSquare className="size-4" /> },
    { value: "history", label: "历史", icon: <History className="size-4" /> },
] as const;
const suggestions = ["概括当前模型和可见对象", "读取上游 DXF 的图层和实体统计", "把当前模型切换到前视图并打开材质显示"];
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
function ReferenceImage({ name, src, size }: { name: string; src?: string; size: string }) {
    const [failed, setFailed] = useState(false);
    if (!src || failed) return <span className={`flex items-center justify-center ${size}`} role="img" aria-label={`参考图不可用：${name}`} title={name}><Image className="size-5 opacity-60" aria-hidden /></span>;
    return <Dialog>
        <DialogTrigger asChild><button type="button" className={`block overflow-hidden rounded-lg ${size}`} aria-label={`预览参考图：${name}`} title={name}><img className="size-full object-contain" src={src} alt="" onError={() => setFailed(true)} /></button></DialogTrigger>
        <DialogContent aria-describedby={undefined} onKeyDown={event => event.stopPropagation()}><DialogTitle className="truncate pr-8">{name}</DialogTitle><img className="mx-auto max-h-[70dvh] object-contain" src={src} alt={name} /></DialogContent>
    </Dialog>;
}
function SavedReferenceImage({ image, agent }: { image: { name: string; storageKey: string }; agent: SketchupAgent }) {
    const [src, setSrc] = useState<string>();
    useEffect(() => {
        const controller = new AbortController();
        void (async () => {
            try {
                const blob = await agent.images.preview(image.storageKey, controller.signal) ?? await agent.images.read(image.storageKey, undefined, controller.signal);
                if (controller.signal.aborted) return;
                const url = URL.createObjectURL(blob);
                setSrc(url);
            } catch (error) {
                if (!controller.signal.aborted) console.error("[sketchup-viewer] 读取 Agent 图片失败", error);
            }
        })();
        return () => {
            controller.abort();
            setSrc(url => {
                if (url) URL.revokeObjectURL(url);
                return undefined;
            });
        };
    }, [agent.images, agent.signal, image.name, image.storageKey]);
    return <ReferenceImage name={image.name} src={src} size="size-16" />;
}
function AttachmentImage({ attachment, agent }: { attachment: AgentAttachment; agent: SketchupAgent }) {
    const [src, setSrc] = useState(attachment.preview);
    useEffect(() => {
        if (src) return;
        const controller = new AbortController();
        void (async () => {
            try {
                const blob = await agent.images.preview(attachment.storageKey, controller.signal) ?? await agent.images.read(attachment.storageKey, undefined, controller.signal);
                if (!controller.signal.aborted && blob) setSrc(URL.createObjectURL(blob));
            } catch {
                // ReferenceImage displays the unavailable state.
            }
        })();
        return () => {
            controller.abort();
            setSrc(current => {
                if (current && current !== attachment.preview) URL.revokeObjectURL(current);
                return current === attachment.preview ? current : undefined;
            });
        };
    }, [agent.images, attachment.preview, attachment.storageKey]);
    return <ReferenceImage name={attachment.name} src={src} size="size-12" />;
}
function AttachmentCard({ attachment, agent, removable, onRemove }: { attachment: AgentAttachment; agent: SketchupAgent; removable: boolean; onRemove(): void }) {
    const image = attachment.mimeType.startsWith("image/");
    const source = attachment.source === "upload" ? "聊天上传" : attachment.source === "current" ? "当前模型" : "上游节点";
    const extension = attachment.name.split(".").pop()?.toUpperCase() ?? "文件";
    const shortName = attachment.name.replace(/\.[^.]+$/, "") || attachment.name;
    return <div className="relative" title={attachment.name}>
        {image ? <AttachmentImage attachment={attachment} agent={agent} /> : <span className="flex size-12 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-lg border border-border px-1 text-center hover:bg-accent" role="img" aria-label={`${source}附件：${attachment.name}，${extension}文件`}>
            <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="text-[9px] font-medium leading-3 text-muted-foreground">{extension}</span>
            <span className="max-w-full truncate text-[9px] leading-3 text-muted-foreground">{shortName}</span>
        </span>}
        {removable && <button type="button" className="absolute -top-1 -right-1 rounded-full p-0.5" aria-label={`移除附件：${attachment.name}`} onClick={event => { event.preventDefault(); event.stopPropagation(); onRemove(); }}><X className="size-3.5" /></button>}
    </div>;
}

export function SketchupAgentPanel({ agent, ready, theme, open, panelRef, onClose, onResizingChange }: {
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
    const historyDisabled = busy || agent.history.saving || !agent.history.ready || Boolean(agent.history.error);
    const uploadDisabled = !ready || busy || agent.uploading;
    const referenceInput = (files: File[]) => { if (!uploadDisabled) void agent.addFiles(files); };

    useEffect(() => { if (busy) setTab("chat"); }, [busy]);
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
        {tab === "history" ? <div ref={historyList} className={agentHistoryList}>
            {!agent.history.threads.length && <AgentEmptyHistory theme={theme} />}
            {agent.history.threads.map(thread => {
                const title = thread.turns[0]?.prompt ?? "新对话";
                return <AgentHistoryRow key={thread.id} title={title} date={dateFormat.format(thread.updatedAt)} theme={theme} selected={thread.id === threadId} disabled={historyDisabled} onSelect={async () => { if (await agent.selectChat(thread.id)) setTab("chat"); }}>
                    <Popover><PopoverTrigger asChild><Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label={`删除对话：${title}`} disabled={historyDisabled}><Trash2 className="size-3.5" /></Button></PopoverTrigger><PopoverContent side="top" role="alertdialog" aria-label="删除这段对话？" className="agent-history-confirm generation-workspace-controls workbench-dialog" onKeyDown={event => event.stopPropagation()}><strong className="font-semibold">删除这段对话？</strong><p className="mt-1 text-xs">模型和图纸内容会保留。</p><div className="mt-2 flex justify-end gap-2"><PopoverClose asChild><Button size="xs" variant="outline">取 消</Button></PopoverClose><PopoverClose asChild><Button size="xs" onClick={() => { focusHistory.current = true; void agent.history.remove(thread.id); }}>删 除</Button></PopoverClose></div></PopoverContent></Popover>
                </AgentHistoryRow>;
            })}
        </div> : <>
            {!agent.turns.length && !agent.status ? <div className="flex min-h-0 flex-1 overflow-y-auto"><div className="flex min-h-fit w-full flex-col"><AgentEmptyChat title="查看模型，或描述要读取的 DXF 内容" prompts={suggestions} theme={theme} disabled={busy} onSelect={agent.setPrompt} /></div></div> : <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5 text-sm" aria-live="polite">
                {agent.turns.map(turn => {
                    const parts = turn.parts ?? (turn.id === agent.liveTurn?.id ? agent.liveTurn.parts : undefined);
                    return <div key={turn.id} className="space-y-2">
                        {turn.images?.length ? <div className="ml-auto flex max-w-[85%] flex-wrap justify-end gap-2">{turn.images.map((image, index) => <SavedReferenceImage key={`${image.storageKey}:${index}`} image={image} agent={agent} />)}</div> : null}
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
                {agent.references.length > 0 && <div className="mb-2 flex max-h-24 flex-wrap items-center gap-2 overflow-y-auto p-1">{agent.references.map(reference => <AttachmentCard key={reference.id} attachment={reference} agent={agent} removable={reference.source === "upload"} onRemove={() => agent.removeUpload(reference)} />)}</div>}
                <AgentPrompt readOnly={agent.history.saving} value={agent.prompt} onChange={event => agent.setPrompt(event.target.value)} onSend={agent.submit} />
                <div className={agentComposerToolbar}>
                    <input ref={picker} type="file" accept="image/*,.dxf,.skp,.glb" multiple hidden onChange={event => { referenceInput(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
                    <Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label="添加附件" title="添加图片、DXF、SKP 或 GLB 附件" disabled={uploadDisabled} onClick={() => picker.current?.click()}><Upload className="size-4" /></Button>
                    <AgentModelSettingsPopover key={open ? agent.selectedModel : null} settings={agent.settings} theme={theme} open={open} busy={busy || agent.history.saving || agent.settingsSaving} canCompact={agent.canCompact} settingsError={agent.settingsError} compactDisabledReason="至少需要三轮有效对话，且聊天记录可用。" update={patch => void agent.updateSettings(patch)} onCompact={() => void agent.compact()}>{agent.model && <PopoverClose asChild><Button variant="ghost" size="sm" disabled={busy || agent.settingsSaving} onClick={() => agent.setModel("")}>跟随画布文本模型</Button></PopoverClose>}</AgentModelSettingsPopover>
                    <div className="min-w-0 flex-1"><ModelPickerControl className={agentComposerModel} disabled={busy || agent.settingsSaving} value={agent.selectedModel} onChange={agent.setModel} options={[...modelOptions.keys()]} label={value => modelOptions.get(value)?.name ?? value} description={value => modelOptions.get(value)?.description ?? ""} /></div>
                    <AgentSend running={busy && !agent.history.saving} disabled={agent.history.saving || agent.settingsSaving || (!busy && (!ready || !agent.history.canSend || !agent.prompt.trim()))} onClick={busy ? agent.stop : agent.submit} />
                </div>
            </AgentComposer>
        </div>}
    </aside>;
}
