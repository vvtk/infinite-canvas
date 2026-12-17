import { LoaderCircle, Maximize2, Pin, PinOff, Upload } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { NodeAgentRun } from "../node-agent";
import type { AgentAttachment } from "../agent-attachments";
import type { AgentTextReference } from "../agent-prompt-references";
import type { CanvasAgentPromptInputProps, CanvasInlinePanel, CanvasNodeContext } from "../types";
import { AttachmentCard, TextReferenceCard } from "./agent-attachment";
import { AgentPrompt, AgentSend, agentComposerModel, agentComposerToolbar } from "./agent-panel";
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

export function useInlineAgentRun<Draft>({ ready, error, send, signal, inline, threadId }: {
    ready: boolean;
    error?: string;
    send(draft: Draft, signal: AbortSignal, threadId?: string): Promise<unknown>;
    signal: AbortSignal;
    inline?: CanvasInlinePanel;
    threadId?: string;
}) {
    const request = useRef<{ draft: Draft; threadId?: string; release?: () => void } | null>(null);
    const [pending, setPending] = useState(false);
    const [failure, setFailure] = useState("");
    function clear() {
        request.current?.release?.();
        request.current = null;
        setPending(false);
    }
    useEffect(() => () => { request.current?.release?.(); request.current = null; }, [signal]);
    useEffect(() => {
        const job = request.current;
        if (!job || signal.aborted || !pending) return;
        if (error) { clear(); setFailure(error); }
        else if (ready) {
            // send 同步接管项目引用；加载期间的停止按钮不再控制已提交的其他会话。
            void send(job.draft, signal, job.threadId).catch(() => { /* 运行结果由对应会话记录 */ });
            clear();
        }
    }, [error, pending, ready, send, signal]);
    return {
        pending: pending && request.current?.threadId === threadId, failure,
        submit(draft: Draft, activate: () => void) {
            if (request.current || signal.aborted) return;
            request.current = { draft, threadId, release: inline?.agentRuns?.hold() };
            setFailure("");
            setPending(true);
            activate();
        },
        stop() {
            if (!request.current || request.current.threadId !== threadId) return;
            clear();
            setFailure("任务已停止，草稿已保留。");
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

export function NodeAgentModelControls({ agent, theme, disabled, open = true }: {
    agent: ComposerAgent;
    theme: CanvasNodeContext["theme"];
    disabled: boolean;
    open?: boolean;
}) {
    const models = new Map(agent.models.map(option => [option.value, modelOptionDisplay(option)]));
    const selected = agent.selectedModel;
    return <>
        <AgentModelSettingsPopover key={open ? selected : null} settings={agent.settings} theme={theme} open={open} busy={disabled}
            canCompact={agent.canCompact} settingsError={agent.settingsError} compactDisabledReason="至少需要三轮有效对话，且聊天记录可用。"
            update={agent.updateSettings} onCompact={agent.compact} onOpenChange={visible => { if (visible) agent.refreshSettings(); }}>
            {agent.model && !agent.modelLocked && <PopoverClose asChild><Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => agent.setModel("")}>跟随画布文本模型</Button></PopoverClose>}
        </AgentModelSettingsPopover>
        <div className="min-w-0 flex-1">
            <ModelPickerControl className={agentComposerModel} disabled={disabled || agent.modelLocked} value={selected} onChange={agent.setModel}
                options={agent.nativeLabel ? [selected] : [...models.keys()]} triggerTitle={agent.nativeLabel || models.get(selected)?.name}
                label={value => models.get(value)?.name ?? value} description={value => models.get(value)?.description ?? ""} />
        </div>
    </>;
}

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
    const referenceCount = attachments.length + agent.textReferences.length;
    const statusText = agent.referenceError;
    const actionText = retrySave ? "重试保存" : canContinue ? "继续任务" : "发送";
    return createPortal(<div data-canvas-shortcuts-ignore data-canvas-no-zoom
        className="relative isolate rounded-2xl border px-3 py-2 shadow-2xl backdrop-blur"
        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, "--agent-input-border": theme.node.stroke } as CSSProperties}
        onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
        onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
        onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); event.stopPropagation(); add(Array.from(event.dataTransfer.files)); } }}
        onPaste={event => { if (event.clipboardData.files.length) { event.preventDefault(); add(Array.from(event.clipboardData.files)); } }}>
        <div className="-mr-1 flex items-center gap-1">
            <div data-canvas-panel-heading className="flex-1 text-[11px] font-medium" style={{ color: theme.node.muted }}>参考内容{referenceCount ? ` · ${referenceCount}` : ""}</div>
            <Button id={`node-agent-open-${ctx.node.id}`} type="button" size="icon-sm" variant="ghost" className="rounded-full" aria-label="张开节点编辑界面" title="张开" onClick={ctx.openPanel}>
                <Maximize2 className="size-3.5" />
            </Button>
            {PromptLibrary && <PromptLibrary onSelect={agent.setPrompt} disabled={disabled} />}
            <Button type="button" size="icon-sm" variant="ghost" className="rounded-full" aria-pressed={pinned} aria-label={pinned ? "取消固定面板" : "固定面板"} title={pinned ? "取消固定面板" : "固定面板"} onClick={() => { void ctx.updateMetadata({ panelPinned: !pinned }).catch(() => {}); }}>
                {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
            </Button>
        </div>
        {referenceCount > 0 && <div className="thin-scrollbar -mx-1 my-2 flex h-14 gap-2 overflow-x-auto overflow-y-hidden px-1">
            {attachments.map((attachment, index) => <AttachmentCard key={`${attachment.id}:${index}`} attachment={attachment} images={agent.images} media={agent.media} readAttachmentFile={agent.readAttachmentFile} signal={agent.signal} disabled={running} onRemove={() => remove(attachment)} />)}
            {agent.textReferences.map(reference => <TextReferenceCard key={reference.id} reference={reference} disabled={running} onRemove={() => agent.removeReferenceNode(reference.id)} />)}
        </div>}
        <NodeAgentPrompt compact Input={PromptInput} value={agent.prompt} references={agent.promptReferences} signal={agent.signal}
            readOnly={running} onChange={agent.setPrompt} onSend={submit} />
        <div className={agentComposerToolbar}>
            <input ref={picker} hidden type="file" accept={fileTypes} multiple onChange={event => { add(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
            <Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" disabled={disabled} onClick={() => picker.current?.click()}
                aria-label={agent.uploading ? "上传中" : "添加附件"} title={agent.uploading ? "上传中" : "添加附件，也可粘贴或拖入"}>
                {agent.uploading ? <LoaderCircle className="size-4 animate-spin" /> : <Upload className="size-4" />}
            </Button>
            <NodeAgentModelControls agent={agent} theme={theme} disabled={disabled} />
            {running ? <AgentSend running label="停止任务" onClick={stop} /> : !agent.missingSession && (
                retrySave || canContinue ? <Button type="button" size="sm" variant="ghost" disabled={sendDisabled} onClick={submit}>{actionText}</Button> :
                <AgentSend running={false} disabled={sendDisabled} label="发送" onClick={submit} />
            )}
        </div>
        {!running && agent.missingSession && <Button size="sm" variant="outline" className="mt-2 w-full" onClick={agent.fromRecord}>基于此记录新建对话</Button>}
        {statusText && <p title={statusText} className="thin-scrollbar absolute inset-x-0 top-full m-0 mt-1 max-h-20 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border px-3 py-1.5 text-xs"
            role="alert" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: "var(--destructive)" }}>{statusText}</p>}
    </div>, inline.target);
}
