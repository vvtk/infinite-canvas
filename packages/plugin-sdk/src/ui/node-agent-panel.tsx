import { Maximize2, Pin, PinOff, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AgentAttachment } from "../agent-attachments";
import type { CanvasInlinePanel, CanvasNodeContext } from "../types";
import { AttachmentCard } from "./agent-attachment";
import { AgentComposer, AgentPrompt, AgentSend, agentComposerModel, agentComposerToolbar } from "./agent-panel";
import { AgentModelSettingsPopover } from "./agent-model-settings";
import { Button } from "./button";
import { ModelPickerControl, modelOptionDisplay } from "./model-picker";
import { PopoverClose } from "./popover";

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

type ModelSettings = Parameters<typeof AgentModelSettingsPopover>[0];
type ComposerAgent = {
    prompt: string;
    setPrompt(value: string): void;
    model: string;
    selectedModel: string;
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
    readAttachmentFile: CanvasNodeContext["plugin"]["files"]["read"];
    signal: AbortSignal;
    addFiles(files: File[]): Promise<void>;
};

export function NodeAgentPanel({ ctx, inline, agent, attachments, remove, fileTypes, running, canSend, canContinue, status, error, send, stop }: {
    ctx: CanvasNodeContext;
    inline: CanvasInlinePanel;
    agent: ComposerAgent;
    attachments: readonly AgentAttachment[];
    remove(attachment: AgentAttachment): void;
    fileTypes: string;
    running: boolean;
    canSend: boolean;
    canContinue: boolean;
    status: string;
    error?: boolean;
    send(): void;
    stop(): void;
}) {
    const picker = useRef<HTMLInputElement>(null);
    if (!inline.target) return null;
    const { theme } = ctx;
    const pinned = Boolean(ctx.node.metadata?.panelPinned);
    const disabled = running || agent.uploading || agent.settingsSaving;
    const add = (files: File[]) => { if (!disabled && files.length) void agent.addFiles(files); };
    const submit = () => { if (!disabled && canSend && (canContinue || agent.prompt.trim())) send(); };
    const models = new Map(agent.models.map(option => [option.value, modelOptionDisplay(option)]));
    return createPortal(<div data-canvas-shortcuts-ignore data-canvas-no-zoom
        className="generation-workspace-controls isolate rounded-2xl" style={{ background: theme.node.panel, color: theme.node.text }}
        onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
        <AgentComposer theme={theme}
            onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
            onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); event.stopPropagation(); add(Array.from(event.dataTransfer.files)); } }}
            onPaste={event => { if (event.clipboardData.files.length) { event.preventDefault(); add(Array.from(event.clipboardData.files)); } }}>
            <div data-canvas-panel-heading className="flex items-center justify-between gap-2 pb-1 text-xs" style={{ color: theme.node.muted }}>
                <span>参考内容{attachments.length ? ` · ${attachments.length}` : ""}</span>
                <div className="flex items-center gap-1">
                    <Button type="button" size="icon-sm" variant="ghost" aria-pressed={pinned} aria-label={pinned ? "取消固定面板" : "固定面板"} title={pinned ? "取消固定面板" : "固定面板"} onClick={() => { void ctx.updateMetadata({ panelPinned: !pinned }).catch(() => {}); }}>{pinned ? <PinOff /> : <Pin />}</Button>
                    <Button id={`node-agent-open-${ctx.node.id}`} type="button" size="icon-sm" variant="ghost" aria-label="张开节点编辑界面" title="张开" onClick={ctx.openPanel}><Maximize2 /></Button>
                </div>
            </div>
            {attachments.length > 0 && <div className="mb-2 flex max-h-24 flex-wrap gap-2 overflow-y-auto p-1">
                {attachments.map((attachment, index) => <AttachmentCard key={`${attachment.id}:${index}`} attachment={attachment} images={agent.images} readAttachmentFile={agent.readAttachmentFile} signal={agent.signal} disabled={running} onRemove={() => remove(attachment)} />)}
            </div>}
            <AgentPrompt value={agent.prompt} readOnly={running} onChange={event => agent.setPrompt(event.target.value)} onSend={submit} />
            <div className={agentComposerToolbar}>
                <input ref={picker} hidden type="file" accept={fileTypes} multiple onChange={event => { add(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
                <Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label="添加附件" title="添加附件" disabled={disabled} onClick={() => picker.current?.click()}><Upload className="size-4" /></Button>
                <AgentModelSettingsPopover settings={agent.settings} theme={theme} open busy={disabled} canCompact={agent.canCompact} settingsError={agent.settingsError}
                    update={agent.updateSettings} onCompact={agent.compact} onOpenChange={open => { if (open) agent.refreshSettings(); }}>
                    {agent.model && <PopoverClose asChild><Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => agent.setModel("")}>跟随画布文本模型</Button></PopoverClose>}
                </AgentModelSettingsPopover>
                <div className="min-w-0 flex-1"><ModelPickerControl className={agentComposerModel} disabled={disabled} value={agent.selectedModel} onChange={agent.setModel}
                    options={[...models.keys()]} label={value => models.get(value)?.name ?? value} description={value => models.get(value)?.description ?? ""} /></div>
                <AgentSend running={running} label={running ? "停止任务" : canContinue ? "继续任务" : "发送消息"} disabled={!running && (disabled || !canSend || (!canContinue && !agent.prompt.trim()))} onClick={running ? stop : submit} />
            </div>
            {(status || agent.referenceError) && <p className="mb-0 mt-2 whitespace-pre-wrap break-words text-xs" role={error || agent.referenceError ? "alert" : "status"} style={{ color: error || agent.referenceError ? "var(--destructive)" : theme.node.muted }}>{agent.referenceError || status}</p>}
        </AgentComposer>
    </div>, inline.target);
}
