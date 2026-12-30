import { resolveImageMentions, restoreImageMentions } from "@workbench/lib/image-reference-prompt";
import { toast } from "sonner";
import { AgentApprovals } from "@workbench/components/agent/agent-approvals";
import { createKey } from "@workbench/stores/use-agent-runs";
import { NativeFilePicker, useDrawingAction } from "./cad-files";
import { displayReferences } from "@infinite-canvas/shared/agent-references";
import { useGoalMenu } from "@workbench/components/agent/use-goal-menu";
import { agentCommands, modelControls, type RecentConversations } from "@workbench/components/agent/slash-commands";
import { agentDisplaySnapshot } from "@infinite-canvas/plugin-sdk";
import { useAgentStatus } from "@infinite-canvas/plugin-sdk/ui/agent-panel";
import type { AgentCommandControls } from "@infinite-canvas/plugin-sdk";
import { AudioLines, Bot, Box, PencilRuler, ImageIcon, Video, BookOpen, FolderPlus, LoaderCircle, Plus, Send, SlidersHorizontal, Square, X } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { ProjectPicker } from "@workbench/components/layout/project-picker";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { Select, SelectContent, SelectGroup, SelectLabel, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@infinite-canvas/plugin-sdk/ui/tooltip";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { AudioSettingsPanel } from "@workbench/components/audio-settings-panel";
import { AgentChatSettings } from "@workbench/components/agent/agent-chat-settings";
import type { ReasoningEffort } from "@infinite-canvas/shared/model-execution";
import { ImageSettingsPanel, imageSizeLabel } from "@workbench/components/image-settings-panel";
import { ImageThumbnail } from "@workbench/components/image-thumbnail";
import { ModelPicker } from "@workbench/components/model-picker";
import { ModelPickerControl } from "@infinite-canvas/plugin-sdk/ui/model-picker";
import { VideoSettingsPanel, videoResolutionLabel, videoSecondsLabel, videoSizeLabel } from "@workbench/components/video-settings-panel";
import { audioFormatLabel, audioSpeedLabel, audioVoiceLabel } from "@workbench/lib/audio-generation";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { getTextAgentSettings, modelOptionLabel, type AiConfig } from "@workbench/stores/use-config-store";
import type { ReferenceImage } from "@workbench/types/image";
import type { CreateMode } from "@workbench/services/create/logs";
import { useVideoSettings } from "@workbench/hooks/use-video-settings";
import { CreationPromptEditor } from "./create-prompt-editor";

const createTypes = [["agent", "Agent 模式", Bot], ["cad", "CAD 模式", PencilRuler], ["sketchup", "SketchUp 模式", Box], ["image", "图片生成", ImageIcon], ["video", "视频生成", Video], ["audio", "音频生成", AudioLines]] as const;

type UpdateAiConfig = <K extends Exclude<keyof AiConfig, "channels">>(key: K, value: AiConfig[K]) => unknown;

import { DocumentCard } from "@infinite-canvas/plugin-sdk/ui/agent-attachment";
import { previewDocument } from "@workbench/components/agent/document-preview";
import { documentAccept } from "@infinite-canvas/shared/agent-document";
import { QueueBar, QueueSend, queueEscape } from "@infinite-canvas/plugin-sdk/ui/agent-queue";
export function CreateComposer({ permissionSession, queue, commands, engineLabel, nativeModel, nativeModels, onNativeModelChange, agentReasoningEffort, onAgentReasoningChange, boundModel, projectId, sessionId, onProjectChange, onCadOpen, blocked, type, onTypeChange, prompt, onPromptChange, references, promptReferences, running, config, updateConfig, onGenerate, onAddFiles, onRemoveReference, onPreviewReference, onOpenPrompts, onOpenAssets, openConfigDialog, onStop, inline = false }: {
    queue?: import("@infinite-canvas/plugin-sdk").AgentQueueControls;
    commands: AgentCommandControls & { recent: RecentConversations };
    engineLabel?: string;
    nativeModel?: string;
    nativeModels: string[];
    onNativeModelChange: (model: string) => void;
    agentReasoningEffort?: ReasoningEffort;
    onAgentReasoningChange?: (effort: ReasoningEffort) => void;
    boundModel?: string;
    projectId?: string;
    permissionSession: string;
    sessionId?: string;
    blocked?: boolean;
    onProjectChange: (id: string) => void;
    onCadOpen: (id: string) => void;
    type: CreateMode;
    onTypeChange: (type: CreateMode) => void;
    prompt: string;
    onPromptChange: (prompt: string) => void;
    references: ReferenceImage[];
    promptReferences?: ReferenceImage[];
    running: boolean;
    config: AiConfig;
    updateConfig: UpdateAiConfig;
    onGenerate: () => void;
    onAddFiles: (files: File[]) => void;
    onRemoveReference: (id: string) => void;
    onPreviewReference: (reference: ReferenceImage, references?: ReferenceImage[]) => void;
    onOpenPrompts: () => void;
    onOpenAssets: () => void;
    openConfigDialog: (shouldPromptContinue?: boolean) => void;
    onStop?: () => void;
    inline?: boolean;
}) {
    const chooseProject = useRef<(id: string) => void>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { config: videoConfig, settings } = useVideoSettings({ ...config, model: config.videoModel || config.model });
    const nativeFile = type === "cad" || type === "sketchup";
    const agentMode = type === "agent" || nativeFile;
    const { codexMode, goalLine } = useGoalMenu(createKey(sessionId ?? ""), agentMode ? commands.codexMode : undefined);
    const systemModel = boundModel || config.textModel;
    const snapshot = commands.snapshot ?? agentDisplaySnapshot(undefined, { native: !!engineLabel,
        model: engineLabel ? nativeModel : modelOptionLabel(config, systemModel), effort: agentReasoningEffort,
        settings: engineLabel ? undefined : getTextAgentSettings(config, systemModel) });
    const { openStatus, statusDialog } = useAgentStatus(createKey(sessionId ?? ""), agentMode ? snapshot : undefined);
    const fileAction = useDrawingAction();
    const maxImages = type === "video" ? settings.maxImages : undefined;
    const disabled = fileAction.busy || (!prompt.trim() && !(agentMode && references.length)) || (running && !queue) || blocked || (maxImages !== undefined && references.length > maxImages);
    const summary = agentMode ? "" : type === "image"
        ? `${imageSizeLabel(config.size).replace(/^(\d+)k/i, "$1K")} · ${Math.max(1, Math.min(10, Number(config.count) || 1))} 张`
        : type === "video"
            ? `${videoResolutionLabel(videoConfig.vquality)} · ${videoSizeLabel(videoConfig.videoSize)} · ${videoSecondsLabel(videoConfig.videoSeconds)}`
            : `${audioVoiceLabel(config.audioVoice)} · ${audioFormatLabel(config.audioFormat)} · ${audioSpeedLabel(config.audioSpeed)}`;
    const modelKey = agentMode ? "textModel" : type === "image" ? "imageModel" : type === "video" ? "videoModel" : "audioModel";
    const pictures = references.filter(item => !item.document);
    const addLabel = agentMode ? "添加附件" : "添加参考图";
    const fileMenu = nativeFile && <NativeFilePicker action={fileAction} sketchup={type === "sketchup"} key={`${type}:${sessionId || "draft"}`}
        session={sessionId} project={projectId} model={nativeModel} disabled={running || !!blocked} onOpen={onCadOpen} />;
    return (
        <div className={inline ? "relative w-full" : "pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-background via-background to-transparent px-3 pb-3 pt-12 sm:px-6 sm:pb-5"}>
            <div data-agent-composer onDragOver={event => { if (agentMode && event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
                onDrop={event => { if (agentMode && !event.defaultPrevented && event.dataTransfer.files.length) { event.preventDefault(); onAddFiles(Array.from(event.dataTransfer.files)); } }}
                onKeyDown={e => queueEscape(e, queue)} className={cn("pointer-events-auto mx-auto max-w-[1000px] rounded-[24px] border bg-card px-3 pb-3 pt-3 sm:px-4 shadow-[0_16px_50px_rgba(0,0,0,0.09)]", (agentMode || onStop) && running && "max-h-[85dvh] overflow-y-auto")}>
                <div className={nativeFile ? "relative pr-8" : "contents"}>
                    {fileMenu && <div className="absolute -right-1 -top-1 z-10">{fileMenu}</div>}
                    {sessionId && <AgentApprovals session={createKey(sessionId)} />}
                    <QueueBar queue={queue} />
                </div>
                <div
                    className={cn("flex min-h-[84px] items-center gap-3 overflow-x-auto px-1 py-2", nativeFile && "mr-8")}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                        event.preventDefault();
                        onAddFiles(Array.from(event.dataTransfer.files));
                    }}
                >
                    <button
                        type="button"
                        className="grid h-[72px] w-14 shrink-0 -rotate-6 place-items-center rounded-sm border border-dashed bg-muted/60 text-muted-foreground transition hover:rotate-0 hover:bg-muted hover:text-foreground"
                        disabled={maxImages !== undefined && references.length >= maxImages}
                        title={maxImages === undefined ? addLabel : `最多 ${maxImages} 张参考图，当前 ${references.length} 张`}
                        onClick={() => fileInput.current?.click()}
                    >
                        <Plus className="size-5" />
                        <span className="sr-only">{addLabel}</span>
                    </button>
                    {maxImages !== undefined && <span className="shrink-0 text-xs text-muted-foreground">参考图 {references.length}/{maxImages}</span>}
                    <TooltipProvider delayDuration={120}>
                        {pictures.map((item, index) => (
                            <Tooltip key={item.id}>
                                <TooltipTrigger asChild>
                                    <div className="group relative h-[72px] w-14 shrink-0 overflow-hidden rounded-sm border">
                                        <button type="button" className="block size-full cursor-zoom-in" aria-label={`查看${item.name}`} onClick={() => onPreviewReference(item, pictures)}>
                                            {item.storageKey
                                                ? <ImageThumbnail storageKey={item.storageKey} alt={item.name} className="size-full" />
                                                : item.url || item.dataUrl ? <img src={item.url || item.dataUrl} alt={item.name} className="size-full object-cover" /> : null}
                                        </button>
                                        <button type="button" className="absolute right-1 top-1 rounded-full bg-background/90 p-1 text-foreground opacity-0 shadow-sm transition group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => onRemoveReference(item.id)}>
                                            <X className="size-3" />
                                            <span className="sr-only">移除参考图</span>
                                        </button>
                                    </div>
                                </TooltipTrigger>
                                <TooltipContent side="top" sideOffset={8} className="border-0 bg-transparent p-0 text-inherit shadow-none [&>svg]:hidden">
                                    <div className="overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-xl">
                                        {item.storageKey
                                            ? <ImageThumbnail storageKey={item.storageKey} alt={item.name} className="size-32" />
                                            : item.url || item.dataUrl ? <img src={item.url || item.dataUrl} alt={item.name} className="size-32 object-cover" /> : null}
                                        <div className="max-w-32 truncate border-t px-2 py-1 text-[11px]">图片{index + 1} · {item.name}</div>
                                    </div>
                                </TooltipContent>
                            </Tooltip>
                        ))}
                        {agentMode && references.map(item => item.document && <DocumentCard key={item.id} file={item.document} preview={previewDocument} onRemove={() => onRemoveReference(item.id)} />)}
                    </TooltipProvider>
                </div>
                <CreationPromptEditor
                    goalLine={<>{goalLine}{statusDialog}</>}
                    onCancelEdit={queue?.editing ? () => queue.edit() : undefined}
                    expandedAction={<>{agentMode && <Button type="button" variant="ghost" size="sm" onClick={() => fileInput.current?.click()}><Plus />添加附件</Button>}{fileMenu}</>}
                    expandedHeader={<>{agentMode && <div className="flex gap-2 overflow-x-auto">
                        {references.map(item => item.document && <DocumentCard key={item.id} file={item.document} preview={previewDocument} onRemove={() => onRemoveReference(item.id)} />)}
                    </div>}<QueueBar queue={queue}/>{queue && (prompt || references.length > 0) && <QueueSend queue={queue}/>}</>}
                    slash={agentMode ? { scope: { cad: type === "cad", sketchup: type === "sketchup", projectId, groupId: commands.groupId, model: boundModel || config.textModel }, items: parent => agentCommands({
                        ...commands, codexMode, openStatus,
                        ...modelControls(config, engineLabel ? nativeModel || "" : boundModel || config.textModel, running || !!blocked,
                            engineLabel ? onNativeModelChange : boundModel ? undefined : model => updateConfig("textModel", model),
                            engineLabel ? { models: nativeModels, effort: agentReasoningEffort, update: onAgentReasoningChange } : undefined),
                        project: running || blocked || nativeFile && !!sessionId ? undefined : { id: projectId, choose: id => chooseProject.current?.(id) },
                    }, parent) } : undefined}
                    value={prompt}
                    references={promptReferences ?? references}
                    placeholder={queue && running ? "输入补充要求或下一条任务…" : type === "sketchup" ? "描述你希望 SketchUp 完成的建模或修改任务…" : type === "cad" ? "描述你希望 AutoCAD 完成的绘图或修改任务…" : agentMode ? "描述你想完成的任务，Agent 会先给出生成卡片，确认后再生成…" : type === "image" ? "描述画面主体、风格、构图、光线和用途，输入 @ 引用参考图…" : type === "video" ? "描述镜头运动、主体动作、场景氛围和画面风格，输入 @ 引用参考图…" : "描述要生成的声音内容、语气和用途，例如温暖自然的中文旁白…"}
                    onChange={onPromptChange}
                    onSubmit={() => { if (disabled) return false; onGenerate(); }}
                />
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <ProjectPicker chooseRef={chooseProject} key={sessionId || "draft"} draft={projectId} member={sessionId ? `session:${sessionId}` : undefined} disabled={fileAction.busy || running || blocked || nativeFile && !!sessionId} onChange={onProjectChange} />
                    <Select disabled={fileAction.busy} value={type} onValueChange={value => {
                        const nextAgent = value === "cad" || value === "sketchup" || value === "agent";
                        if (agentMode && !nextAgent) {
                            if (references.some(item => item.document)) { toast.info("请先移除文档附件再切换到生成模式。"); return; }
                            try { onPromptChange(displayReferences(resolveImageMentions(prompt, references))); }
                            catch (error) { toast.error((error as Error).message); return; }
                        } else if (!agentMode && nextAgent) onPromptChange(restoreImageMentions(prompt, references));
                        onTypeChange(value as CreateMode);
                    }}>
                        <SelectTrigger aria-label="创作类型" className="h-8 shrink-0 rounded-lg border-0 bg-muted/50 shadow-none data-[state=open]:bg-accent [&[data-state=open]>.canvas-select-chevron]:rotate-180"><SelectValue /></SelectTrigger>
                        <SelectContent side="top" align="start" className="w-56 rounded-xl p-0.5">
                            <SelectGroup>
                                <SelectLabel className="px-3 py-2 text-xs text-muted-foreground">创作类型</SelectLabel>
                                {createTypes.filter(([value]) => value === "sketchup" ? window.canvasDesktop?.sketchup : value !== "cad" || window.canvasDesktop?.autocad).map(([value, label, Icon]) => <SelectItem key={value} value={value} className="rounded-lg py-3 pl-3 data-[state=checked]:bg-accent"><Icon className="size-4" />{label}</SelectItem>)}
                            </SelectGroup>
                        </SelectContent>
                    </Select>
                    {agentMode && engineLabel ? <ModelPickerControl value={nativeModel} options={nativeModels} label={model => model} onChange={onNativeModelChange} disabled={running || blocked} placeholder="选择模型" unavailableLabel={nativeModel ? `${nativeModel}（当前不可用）` : "暂无可用模型"} className="min-w-28 max-w-[min(100%,220px)] flex-1 sm:flex-none" />
                    : agentMode && boundModel ? <span className="truncate text-sm" title="新建对话可更换模型">{modelOptionLabel(config, boundModel)}</span> : <ModelPicker
                        config={config}
                        value={agentMode ? config.textModel : config[modelKey] || config.model}
                        capability={agentMode ? "text" : type}
                        onChange={(model) => updateConfig(modelKey, model)}
                        className="min-w-28 max-w-[min(100%,220px)] flex-1 sm:flex-none"
                        onMissingConfig={() => openConfigDialog(false)}
                    />}
                    {agentMode ? <AgentChatSettings session={permissionSession} model={engineLabel ? nativeModel ?? "" : boundModel || config.textModel} theme={theme}
                        busy={running || !!blocked} compact={commands.compact} native={engineLabel ? {
                            effort: agentReasoningEffort, change: onAgentReasoningChange, snapshot,
                        } : undefined} /> : <Popover>
                        <PopoverTrigger asChild>
                            <Button type="button" variant="outline" aria-label="生成参数" className="h-8 shrink-0 rounded-full px-2.5 font-normal sm:px-3">
                                <SlidersHorizontal data-icon="inline-start" />
                                <span className="hidden max-w-48 truncate xl:inline">{summary}</span>
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent align="start" side="top" collisionPadding={12} onOpenAutoFocus={(event) => event.preventDefault()}
                            className={cn("thin-scrollbar overflow-y-auto overscroll-contain p-4", type === "image" ? "max-h-[min(680px,var(--radix-popover-content-available-height,70dvh))] w-[min(520px,calc(100vw-24px))]" : "max-h-[min(560px,var(--radix-popover-content-available-height,70dvh))] w-[min(340px,calc(100vw-24px))]")}>
                            {type === "image"
                                ? <ImageSettingsPanel config={{ ...config, model: config.imageModel || config.model }} onConfigChange={(key, value) => updateConfig(key, value)} theme={theme} showTitle={false} className="w-full space-y-4" />
                                : type === "video"
                                    ? <VideoSettingsPanel config={{ ...config, model: config.videoModel || config.model }} onConfigChange={(key, value) => updateConfig(key, value)} theme={theme} showTitle={false} className="w-full space-y-4" />
                                    : <AudioSettingsPanel config={{ ...config, model: config.audioModel || config.model }} onConfigChange={(key, value) => updateConfig(key, value)} theme={theme} showTitle={false} className="w-full space-y-4" />}
                        </PopoverContent>
                    </Popover>}
                    <TooltipProvider>
                        <ComposerTool label="提示词库" icon={<BookOpen className="size-4" />} onClick={onOpenPrompts} />
                        <ComposerTool label="我的资产" icon={<FolderPlus className="size-4" />} onClick={onOpenAssets} />
                    </TooltipProvider>
                    {queue && (prompt || references.length > 0) && <QueueSend queue={queue} />}
                    {(!queue || running) && <Button type="button" size="icon" className="ml-auto shrink-0 rounded-full" disabled={running ? !onStop : disabled} aria-busy={running} onClick={running && onStop ? onStop : onGenerate}>
                        {running && onStop ? <Square className="size-4 fill-current" /> : running ? <LoaderCircle className="animate-spin" /> : <Send />}
                        <span className="sr-only">{running && onStop ? "停止" : "生成"}</span>
                    </Button>}
                </div>
            </div>
            <input
                ref={fileInput}
                type="file"
                accept={agentMode ? `image/*,${documentAccept}` : "image/*"}
                multiple
                className="hidden"
                onChange={(event) => {
                    if (event.target.files) onAddFiles(Array.from(event.target.files));
                    event.target.value = "";
                }}
            />
        </div>
    );
}

function ComposerTool({ label, icon, onClick }: { label: string; icon: ReactNode; onClick: () => void }) {
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={label} onClick={onClick}>{icon}</Button>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
        </Tooltip>
    );
}
