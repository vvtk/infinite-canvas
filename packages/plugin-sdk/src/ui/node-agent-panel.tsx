import { LoaderCircle, Maximize2, Pin, PinOff, Play, Plus, Square } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { NodeAgentRun } from "../node-agent";
import type { AgentAttachment } from "../agent-attachments";
import type { AgentTextReference } from "../agent-prompt-references";
import type { CanvasAgentPromptInputProps, CanvasInlinePanel, CanvasNodeContext } from "../types";
import { AttachmentCard, TextReferenceCard } from "./agent-attachment";
import { AgentPrompt } from "./agent-panel";
import { AgentModelSettingsPopover } from "./agent-model-settings";
import { Button } from "./button";
import { ModelPickerControl, modelOptionDisplay } from "./model-picker";
import { PopoverClose } from "./popover";

export function useNodeAgentSession(ctx: CanvasNodeContext, thread?: { id: string; updatedAt: number }) {
    const { models, node: { id: nodeId } } = ctx;
    const threadId = thread?.id;
    const [session, setSession] = useState<{ threadId?: string; model?: string; nativeLabel?: string; missing?: boolean }>();
    useEffect(() => {
        let active = true;
        void models.getAgentSession?.({ nodeId, threadId }).then(result => {
            if (active) setSession({ threadId, ...result });
        }).catch(() => { if (active) setSession(undefined); });
        return () => { active = false; };
    }, [models, nodeId, threadId, thread?.updatedAt]);
    return session?.threadId === threadId ? session : undefined;
}

export function useNodeAgentDelegation(job: CanvasInlinePanel["delegation"], ready: boolean, error: string, run: NodeAgentRun) {
    useEffect(() => {
        if (error) job?.fail(error);
        else if (ready) job?.start(run);
    }, [job, ready, error, run]);
}

export function useInlineAgentRun<Draft>({ ready, error, send, signal }: {
    ready: boolean;
    error?: string;
    send(draft: Draft, signal: AbortSignal): Promise<unknown>;
    signal: AbortSignal;
}) {
    const request = useRef<{ draft: Draft; controller: AbortController; started: boolean } | null>(null);
    const [pending, setPending] = useState(false);
    const [failure, setFailure] = useState("");
    useEffect(() => {
        const job = request.current;
        if (!job || job.started || signal.aborted || !pending) return;
        if (error) {
            request.current = null;
            setPending(false);
            setFailure(error);
        } else if (ready) {
            job.started = true;
            const active = AbortSignal.any([signal, job.controller.signal]);
            void send(job.draft, active).catch(reason => {
                if (!signal.aborted) setFailure(active.aborted ? "任务已停止。" : reason instanceof Error ? reason.message : String(reason));
            }).finally(() => {
                if (request.current === job) request.current = null;
                if (!signal.aborted) setPending(false);
            });
        }
    }, [error, pending, ready, send, signal]);
    return {
        pending, failure,
        submit(draft: Draft, activate: () => void) {
            if (request.current || signal.aborted) return;
            request.current = { draft, controller: new AbortController(), started: false };
            setFailure("");
            setPending(true);
            activate();
        },
        stop() {
            const job = request.current;
            if (!job) return;
            job.controller.abort(new Error("任务已停止。"));
            if (!job.started) {
                request.current = null;
                setPending(false);
                setFailure("任务已停止，草稿已保留。");
            }
        },
    };
}

export function NodeAgentPrompt({ Input, ...props }: CanvasAgentPromptInputProps & { Input?: CanvasInlinePanel["PromptInput"] }) {
    if (Input) return <Input {...props} />;
    return <AgentPrompt value={props.value} readOnly={props.readOnly} onChange={event => props.onChange(event.target.value)} onSend={props.onSend}
        {...(props.compact ? { className: "h-20 w-full thin-scrollbar rounded-xl border border-transparent bg-transparent px-3 py-2 text-sm leading-5 shadow-none focus:border-[var(--agent-input-border)] dark:bg-transparent" } : {})} />;
}

type ModelSettings = Parameters<typeof AgentModelSettingsPopover>[0];
type ComposerAgent = {
    prompt: string;
    setPrompt(value: string): void;
    promptReferences: CanvasAgentPromptInputProps["references"];
    textReferences: readonly AgentTextReference[];
    removeReferenceNode(nodeId: string): void;
    model: string;
    selectedModel: string;
    nativeLabel?: string;
    modelLocked?: boolean;
    missingSession?: boolean;
    fromRecord?(): void;
    models: ReturnType<CanvasNodeContext["models"]["listModels"]>;
    setModel(value: string): void;
    settings: ModelSettings["settings"];
    settingsSaving: boolean;
    settingsError: string;
    canCompact: boolean;
    updateSettings: ModelSettings["update"];
    compact(): void;
    refreshSettings(): void;
    uploading: boolean;
    referenceError: string;
    images: CanvasNodeContext["images"];
    media: CanvasNodeContext["media"];
    readAttachmentFile: CanvasNodeContext["plugin"]["files"]["read"];
    signal: AbortSignal;
    addFiles(files: File[]): Promise<void>;
};

export function NodeAgentPanel({ ctx, inline, agent, attachments, remove, fileTypes, running, canSend, canContinue, retrySave, send, stop }: {
    ctx: CanvasNodeContext;
    inline: CanvasInlinePanel;
    agent: ComposerAgent;
    attachments: readonly AgentAttachment[];
    remove(attachment: AgentAttachment): void;
    fileTypes: string;
    running: boolean;
    canSend: boolean;
    canContinue: boolean;
    retrySave?(): void;
    send(): void;
    stop(): void;
}) {
    const picker = useRef<HTMLInputElement>(null);
    if (!inline.target) return null;
    const { theme } = ctx;
    const { PromptInput, PromptLibrary } = inline;
    const pinned = Boolean(ctx.node.metadata?.panelPinned);
    const disabled = running || agent.uploading || agent.settingsSaving;
    const sendDisabled = !running && (disabled || !canSend || (!retrySave && !canContinue && !agent.prompt.trim()));
    const add = (files: File[]) => { if (!disabled && files.length) void agent.addFiles(files); };
    const submit = () => { if (!running && !sendDisabled && !agent.missingSession) (retrySave ?? send)(); };
    const models = new Map(agent.models.map(option => [option.value, modelOptionDisplay(option)]));
    const statusText = agent.referenceError;
    const actionText = retrySave ? "重试保存" : canContinue ? "继续任务" : "发送";
    return createPortal(<div data-canvas-shortcuts-ignore data-canvas-no-zoom
        className="relative isolate rounded-2xl border p-3 shadow-2xl backdrop-blur"
        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, "--agent-input-border": theme.node.stroke } as CSSProperties}
        onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
        onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
        onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); event.stopPropagation(); add(Array.from(event.dataTransfer.files)); } }}
        onPaste={event => { if (event.clipboardData.files.length) { event.preventDefault(); add(Array.from(event.clipboardData.files)); } }}>
        <div className="absolute right-2 top-2 z-10 flex justify-end">
            <Button type="button" size="icon-xs" variant="ghost" aria-pressed={pinned} aria-label={pinned ? "取消固定面板" : "固定面板"} title={pinned ? "取消固定面板" : "固定面板"} onClick={() => { void ctx.updateMetadata({ panelPinned: !pinned }).catch(() => {}); }}>
                {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
            </Button>
        </div>
        <div className="mb-2">
            <div data-canvas-panel-heading className="mb-1.5 pr-6 text-[11px] font-medium" style={{ color: theme.node.muted }}>参考内容{attachments.length + agent.textReferences.length ? ` · ${attachments.length + agent.textReferences.length}` : ""}</div>
            <div className="thin-scrollbar -mx-1 flex h-14 gap-2 overflow-x-auto overflow-y-hidden px-1">
                {attachments.map((attachment, index) => <AttachmentCard key={`${attachment.id}:${index}`} attachment={attachment} images={agent.images} media={agent.media} readAttachmentFile={agent.readAttachmentFile} signal={agent.signal} disabled={running} onRemove={() => remove(attachment)} />)}
                {agent.textReferences.map(reference => <TextReferenceCard key={reference.id} reference={reference} disabled={running} onRemove={() => agent.removeReferenceNode(reference.id)} />)}
                <Button type="button" variant="ghost" className="size-12 shrink-0 rounded-xl border bg-transparent p-0" style={{ borderColor: theme.toolbar.border, color: theme.node.muted }}
                    aria-label={agent.uploading ? "上传中" : "添加附件"} title={agent.uploading ? "上传中" : "添加附件"} disabled={disabled} onClick={() => picker.current?.click()}>
                    {agent.uploading ? <LoaderCircle className="size-4 animate-spin" /> : <Plus className="size-4" />}
                </Button>
                <input ref={picker} hidden type="file" accept={fileTypes} multiple onChange={event => { add(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
            </div>
        </div>
        <NodeAgentPrompt compact Input={PromptInput} value={agent.prompt} references={agent.promptReferences} signal={agent.signal}
            readOnly={running} onChange={agent.setPrompt} onSend={submit} />
        <div className="mt-2 grid min-w-0 grid-cols-[auto_minmax(0,1fr)_minmax(0,1.15fr)] items-center gap-2">
            <div className="flex shrink-0 items-center gap-1">
                <Button id={`node-agent-open-${ctx.node.id}`} type="button" size="icon-sm" variant="ghost" className="rounded-full" aria-label="张开节点编辑界面" title="张开" onClick={ctx.openPanel}>
                    <Maximize2 className="size-3.5" />
                </Button>
                {PromptLibrary && <PromptLibrary onSelect={agent.setPrompt} disabled={disabled} />}
            </div>
            {agent.nativeLabel ? <span className="col-span-2 truncate text-xs">{agent.nativeLabel}</span> : <>
            <ModelPickerControl className="h-8 min-w-0 rounded-full" fullWidth disabled={disabled || agent.modelLocked} value={agent.selectedModel} onChange={agent.setModel}
                options={[...models.keys()]} label={value => models.get(value)?.name ?? value} description={value => models.get(value)?.description ?? ""} />
            <AgentModelSettingsPopover settings={agent.settings} theme={theme} open busy={disabled} canCompact={agent.canCompact} settingsError={agent.settingsError}
                canvasTrigger
                update={agent.updateSettings} onCompact={agent.compact} onOpenChange={open => { if (open) agent.refreshSettings(); }}>
                {agent.model && <PopoverClose asChild><Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => agent.setModel("")}>跟随画布文本模型</Button></PopoverClose>}
            </AgentModelSettingsPopover></>}
            {agent.missingSession ? <Button variant="outline" className="col-span-full" onClick={agent.fromRecord}>基于此记录新建对话</Button> :
            <Button type="button" variant={running ? "destructive" : "default"} className="col-span-full h-9 w-full gap-1.5 rounded-lg px-3 disabled:border disabled:opacity-100"
                style={sendDisabled ? { background: theme.toolbar.activeBg, borderColor: theme.node.stroke, color: theme.node.faint } : undefined}
                disabled={sendDisabled} aria-label={running ? "停止任务" : actionText} onClick={running ? stop : submit}>
                {running ? <><LoaderCircle className="size-4 animate-spin" /><Square className="size-3.5 fill-current" /></> : <Play className="size-4" />}
                {running ? "停止" : actionText}
            </Button>}
        </div>
        {statusText && <p title={statusText} className="thin-scrollbar absolute inset-x-0 top-full m-0 mt-1 max-h-20 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border px-3 py-1.5 text-xs"
            role="alert" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: "var(--destructive)" }}>{statusText}</p>}
    </div>, inline.target);
}
