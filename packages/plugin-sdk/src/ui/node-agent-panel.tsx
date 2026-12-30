import { LoaderCircle, Maximize2, Pin, PinOff, Play, Plus, Square } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { NodeAgentRun } from "../node-agent";
import type { AgentAttachment } from "../agent-attachments";
import type { AgentTextReference } from "../agent-prompt-references";
import type { CanvasAgentPromptInputProps, CanvasInlinePanel, CanvasNodeContext, CodexSelection, NodeAgentSession } from "../types";
import { QueueBar, QueueSend, queueEscape } from "./agent-queue";
import { AttachmentCard, TextReferenceCard } from "./agent-attachment";
import { agentActivity } from "../agent-usage";
import { AgentPrompt, AgentNativeProgress, AgentUsageBar, useAgentStatus, agentComposerModel } from "./agent-panel";
import { AgentModelSettingsPopover } from "./agent-model-settings";
import { Button } from "./button";
import { ModelPickerControl, modelOptionDisplay } from "./model-picker";
import { PopoverClose } from "./popover";

export function useNodeAgentSession(ctx: CanvasNodeContext, history: {
    selected: string; active?: { id: string; updatedAt: number }; ready: boolean; busy(id: string): boolean;
}, inline?: CanvasInlinePanel) {
    const { models } = ctx.plugin;
    const nodeId = ctx.node.id;
    const { selected, active: thread, ready } = history;
    const running = history.busy(selected);
    const [loaded, setLoaded] = useState<{ id: string; session?: NodeAgentSession }>();
    const [choice, setChoice] = useState<{ id: string; selection: CodexSelection; saving: boolean }>();
    const [failed, setFailed] = useState<string>();
    const [revision, refresh] = useState(0);
    const subscribe = inline?.subscribeAgentSettings;
    useEffect(() => subscribe?.(() => refresh(value => value + 1)), [subscribe]);
    const current = loaded?.id === selected ? loaded : undefined;
    const session = current?.session;
    const saving = choice?.id === selected && choice.saving;
    // 首轮消息先入历史，稍后才建立原生绑定；运行期间保留本轮已选的模型。
    const hold = saving || (running && !!session);
    useEffect(() => {
        if (!ready || hold) return;
        let active = true;
        void models.getAgentSession({ nodeId, threadId: thread?.id }).then(result => {
            if (!active) return;
            setLoaded({ id: selected, session: result });
            if (thread) setChoice(previous => previous?.id === selected && !previous.saving ? undefined : previous);
        }).catch(() => { if (active) setLoaded({ id: selected }); });
        return () => { active = false; };
    }, [models, nodeId, selected, thread?.id, thread?.updatedAt, ready, hold, revision]);

    const codex = session?.codex;
    const selection = codex && (choice?.id === selected ? choice.selection
        : { model: session?.model ?? "", effort: codex.effort, interaction: codex.interaction });
    const unavailable = !!selection && !codex?.models.includes(selection.model);
    async function updateCodex(patch: Partial<CodexSelection>) {
        if (!selection || saving || history.busy(selected) || session?.missing) return;
        const next = { ...selection, ...patch };
        if (!codex?.models.includes(next.model)) return;
        setFailed(undefined);
        setChoice({ id: selected, selection: next, saving: !!thread });
        if (!thread) return;
        try {
            await models.setCodexSession({ nodeId, threadId: selected, selection: next });
            setLoaded(previous => previous?.id === selected ? { id: selected, session: {
                ...session, model: next.model, codex: { ...codex, effort: next.effort, interaction: next.interaction },
            } } : previous);
        } catch {
            setFailed(selected);
        } finally {
            setChoice(previous => previous?.id === selected ? undefined : previous);
        }
    }
    const error = current && !session ? "会话设置读取失败，请重新打开面板。" : failed === selected ? "模型设置未保存，请重试。"
        : unavailable ? "模型不可用，请检查 Codex 配置" : "";
    return {
        session, selection, updateCodex, error, saving, unavailable,
        permission: inline?.agentRuns?.permission,
        codexDraft: !thread ? selection : undefined,
    };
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
    const request = useRef<{ draft: Draft; threadId?: string; startedAt: number; release?: () => void } | null>(null);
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
        loading: pending && request.current?.threadId ? { id: request.current.threadId, startedAt: request.current.startedAt } : undefined,
        submit(draft: Draft, activate: () => void) {
            if (request.current || signal.aborted) return;
            request.current = { draft, threadId, startedAt: Date.now(), release: inline?.agentRuns?.hold() };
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
    queue?: import("../types").AgentQueueControls;
    conversation?: { last?: import("./agent-queue").HistoryActions };
    artifactScope: { canvasId: string; nodeId: string; threadId: string };
    toolDescriptions: Record<string, string>;
    toolLabels: Record<string, string>;
    snapshot?: NonNullable<CanvasAgentPromptInputProps["commands"]>["snapshot"];
    selectChat(id: string | null, keepDraft?: boolean): Promise<boolean>;
    prompt: string;
    setPrompt(value: string): void;
    promptReferences: CanvasAgentPromptInputProps["references"];
    textReferences: readonly AgentTextReference[];
    removeReferenceNode(nodeId: string): void;
    model: string;
    selectedModel: string;
    agentSession: ReturnType<typeof useNodeAgentSession>;
    resumeGoal?(): void;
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

export function nodeAgentCommands(agent: ComposerAgent, history?: () => void): CanvasAgentPromptInputProps["commands"] {
    const { session, selection, updateCodex, unavailable } = agent.agentSession;
    const enabled = session && !agent.settingsSaving && !agent.missingSession;
    const options = selection ? session?.codex?.models.map(value => ({ value, label: value })) : agent.models.map(option => ({ value: option.value, label: modelOptionDisplay(option).name }));
    return {
        node: { canvasId: agent.artifactScope.canvasId, nodeId: agent.artifactScope.nodeId, threadId: agent.artifactScope.threadId, descriptions: agent.toolDescriptions, labels: agent.toolLabels },
        codexMode: selection && enabled ? {
            interaction: selection.interaction, choose: interaction => void updateCodex({ interaction }),
            resumeGoal: unavailable ? undefined : agent.resumeGoal,
            endGoal: () => updateCodex({ interaction: { mode: "none" } }),
        } : undefined,
        groupId: session?.codex?.groupId, textModel: agent.selectedModel,
        model: options?.find(m => m.value === agent.selectedModel)?.label ?? agent.selectedModel,
        models: enabled && (selection || !session?.model) ? options?.map(m => ({ ...m, checked: m.value === agent.selectedModel,
            choose: () => selection ? void updateCodex({ model: m.value }) : agent.setModel(m.value),
        })) : undefined,
        effort: selection?.effort ?? agent.settings?.reasoningEffort, gemini: agent.settings?.gemini,
        setEffort: !enabled || unavailable ? undefined : selection ? effort => void updateCodex({ effort })
            : agent.settings ? reasoningEffort => agent.updateSettings({ reasoningEffort }) : undefined,
        compact: enabled && agent.canCompact ? agent.compact : undefined,
        create: enabled && !agent.uploading ? () => void agent.selectChat(null, true) : undefined, history,
        snapshot: agent.snapshot, queue: agent.queue, fork: agent.conversation?.last?.fork,
    };
}

export function NodeAgentModelControls({ agent, theme, busy, canvas = false, container }: {
    agent: ComposerAgent;
    theme: CanvasNodeContext["theme"];
    busy: boolean;
    canvas?: boolean;
    container?: HTMLElement | null;
}) {
    const { session, selection, updateCodex, unavailable } = agent.agentSession;
    const disabled = busy || agent.settingsSaving || !session || !!agent.missingSession;
    const models = new Map(agent.models.map(option => [option.value, modelOptionDisplay(option)]));
    const picker = <ModelPickerControl className={canvas ? "h-8 min-w-0 rounded-full" : agentComposerModel} fullWidth={canvas}
        disabled={disabled || (!selection && !!session?.model)} value={agent.selectedModel}
        onChange={selection ? model => void updateCodex({ model }) : agent.setModel} options={session?.codex?.models ?? [...models.keys()]}
        label={value => models.get(value)?.name ?? value} description={value => models.get(value)?.description ?? ""}
        triggerTitle={selection?.model || undefined} unavailableLabel={selection?.model ? `${selection.model}（当前不可用）` : undefined} />;
    const permission = agent.agentSession.permission?.(agent.artifactScope.threadId, disabled);
    const settings = selection ? <AgentModelSettingsPopover permission={permission} theme={theme} open canvasTrigger={canvas} busy={disabled || unavailable}
        native={{ ...selection, snapshot: agent.snapshot }} canCompact={agent.canCompact} onCompact={agent.compact}
        update={patch => { if (patch.reasoningEffort) void updateCodex({ effort: patch.reasoningEffort }); }} /> : <AgentModelSettingsPopover permission={permission} settings={agent.settings} theme={theme} open busy={disabled} canCompact={agent.canCompact} settingsError={agent.settingsError}
        canvasTrigger={canvas} compactDisabledReason={canvas ? undefined : "至少需要三轮有效对话，且聊天记录可用。"}
        update={agent.updateSettings} onCompact={agent.compact} onOpenChange={open => { if (open) agent.refreshSettings(); }}>
        {agent.model && <PopoverClose asChild><Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => agent.setModel("")}>跟随画布文本模型</Button></PopoverClose>}
    </AgentModelSettingsPopover>;
    return canvas ? <>{picker}{settings}</> : <>{settings}<div className="min-w-0 flex-1">{picker}</div></>;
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
    const { statusDialog, openStatus } = useAgentStatus(agent.artifactScope.threadId, agent.snapshot, ctx.theme);
    const activity = agentActivity(agent.snapshot);
    if (!inline.target) return null;
    const { theme } = ctx;
    const questions = inline.agentRuns?.questions?.(agent.artifactScope.threadId);
    if (questions) return createPortal(<div className="flex max-h-[75dvh] flex-col" style={{ color: theme.node.text }} data-canvas-shortcuts-ignore data-canvas-no-zoom>
        {questions.waiting}{questions.card}
    </div>, inline.target);
    const { PromptInput, PromptLibrary } = inline;
    const pinned = Boolean(ctx.node.metadata?.panelPinned);
    const queue = agent.queue && (running || agent.queue.items.length && !canContinue && !retrySave) ? agent.queue : undefined;
    const disabled = (running && !queue) || agent.uploading || agent.settingsSaving;
    const { session, unavailable, error } = agent.agentSession;
    const sendDisabled = !running && (disabled || !canSend || (!retrySave && (!session || unavailable || (!canContinue && !agent.prompt.trim() && !attachments.length))));
    const add = (files: File[]) => { if (!disabled && files.length) void agent.addFiles(files); };
    const submit = () => { if (queue) return queue.submit(); if (!running && !sendDisabled && !agent.missingSession) (retrySave ?? send)(); };
    const statusText = agent.referenceError || error;
    const actionText = retrySave ? "重试保存" : canContinue ? "继续任务" : "发送";
    return createPortal(<div data-agent-composer data-canvas-shortcuts-ignore data-canvas-no-zoom
        className="relative isolate rounded-2xl border p-3 shadow-2xl backdrop-blur"
        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, "--agent-input-border": theme.node.stroke } as CSSProperties}
        onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => { queueEscape(event, queue); event.stopPropagation(); }}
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
                {attachments.map((attachment, index) => <AttachmentCard key={`${attachment.id}:${index}`} attachment={attachment} images={agent.images} media={agent.media} readAttachmentFile={agent.readAttachmentFile} signal={agent.signal} disabled={running && !agent.queue} onRemove={() => remove(attachment)} />)}
                {agent.textReferences.map(reference => <TextReferenceCard key={reference.id} reference={reference} disabled={running && !agent.queue} onRemove={() => agent.removeReferenceNode(reference.id)} />)}
                <Button type="button" variant="ghost" className="size-12 shrink-0 rounded-xl border bg-transparent p-0" style={{ borderColor: theme.toolbar.border, color: theme.node.muted }}
                    aria-label={agent.uploading ? "上传中" : "添加附件"} title={agent.uploading ? "上传中" : "添加附件"} disabled={disabled} onClick={() => picker.current?.click()}>
                    {agent.uploading ? <LoaderCircle className="size-4 animate-spin" /> : <Plus className="size-4" />}
                </Button>
                <input ref={picker} hidden type="file" accept={fileTypes} multiple onChange={event => { add(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
            </div>
        </div>
        {statusDialog}
        {(agent.snapshot?.draft || agent.snapshot?.plan?.source === "codex-native") && <div className="max-h-36 overflow-y-auto"><AgentNativeProgress snapshot={agent.snapshot} /></div>}
        {activity && <p role="status" className="truncate text-xs" style={{ color: theme.node.muted }}>{activity}</p>}
        <AgentUsageBar theme={theme} snapshot={agent.snapshot} onOpen={openStatus} />
        <QueueBar queue={agent.queue} theme={theme}/>
        {queue && (agent.prompt || attachments.length > 0) && <QueueSend queue={queue}/>}
        <NodeAgentPrompt compact commands={nodeAgentCommands(agent)} Input={PromptInput} value={agent.prompt} references={agent.promptReferences} signal={agent.signal}
            readOnly={running && !queue} onChange={agent.setPrompt} onSend={submit} />
        <div className="mt-2 grid min-w-0 grid-cols-[auto_minmax(0,1fr)_minmax(0,1.15fr)] items-center gap-2">
            <div className="flex shrink-0 items-center gap-1">
                <Button id={`node-agent-open-${ctx.node.id}`} type="button" size="icon-sm" variant="ghost" className="rounded-full" aria-label="张开节点编辑界面" title="张开" onClick={ctx.openPanel}>
                    <Maximize2 className="size-3.5" />
                </Button>
                {PromptLibrary && <PromptLibrary onSelect={agent.setPrompt} disabled={disabled} />}
            </div>
            <NodeAgentModelControls agent={agent} theme={theme} busy={running || disabled} canvas />
            {agent.missingSession ? <Button variant="outline" className="col-span-full" onClick={agent.fromRecord}>基于此记录新建对话</Button> :
            (!queue || running) && <Button type="button" variant={running ? "destructive" : "default"} className="col-span-full h-9 w-full gap-1.5 rounded-lg px-3 disabled:border disabled:opacity-100"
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
