import { useSystemChannelStore } from "@workbench/features/llmroam/system-channel";
import { useSyncExternalStore } from "react";
import { Image as ImageIcon, MessageSquare, Music2, Pin, PinOff, Play, Settings2, Square, Video } from "lucide-react";
import type { CanvasNodeContentProps, CanvasNodePanelProps } from "@infinite-canvas/plugin-sdk";
import { nodeGenerate, nodeStop } from "@infinite-canvas/plugin-sdk/builtin";
import { type CanvasGenerationMode, type CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";
import { formatConfigReference } from "@infinite-canvas/shared/canvas/config-references";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { ModelPicker } from "@workbench/components/model-picker";
import { useConfigStore, useEffectiveConfig } from "@workbench/stores/use-config-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { buildGenerationConfig, getConfigImageOutput } from "@workbench/lib/canvas/canvas-generation-helpers";
import { buildNodeGenerationInputs } from "../canvas-node-generation";
import { nodeContentScale } from "@workbench/lib/canvas/canvas-node-size";
import { CanvasImageSettingsPopover } from "../canvas-image-settings-popover";
import { CanvasVideoSettingsPopover } from "../canvas-video-settings-popover";
import { CanvasAudioSettingsPopover } from "../canvas-audio-settings-popover";
import { CanvasPromptChipInput, type PromptChipReference } from "../canvas-prompt-chip-input";
import { imageReferenceLabel } from "@workbench/lib/image-reference-prompt";
import { CanvasNodeReferenceBar } from "../canvas-node-reference-bar";
import { isNodeGenerationStopped } from "@workbench/lib/canvas/confirm-node-stop";
import { hostActions } from "@workbench/lib/canvas/host-actions";
import { CanvasTextSettingsPopover } from "../canvas-text-settings-popover";

const modes = [["image", "生图", ImageIcon], ["text", "文本", MessageSquare], ["video", "视频", Video], ["audio", "音频", Music2]] as const;

function useConfigNode(ctx: CanvasNodeContentProps["ctx"]) {
    const snapshot = useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const node = snapshot.nodes.find(node => node.id === ctx.node.id) ?? ctx.node;
    const inputs = buildNodeGenerationInputs(node.id, snapshot.nodes, snapshot.connections, "render", ctx.scope);
    const resources = [...new Map(inputs.flatMap(input => input.type === "group" ? input.children : [input]).map(input => [input.nodeId, input])).values()];
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const report = (error: unknown) => { if (!ctx.scope.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); };
    const update = (metadata: Partial<CanvasNodeMetadata>) => { void ctx.updateMetadata(metadata).catch(report); };
    return { node, snapshot, inputs, resources, theme, report, update };
}

export function ConfigContent({ ctx }: CanvasNodeContentProps) {
    const { node, snapshot, resources, theme, report, update } = useConfigNode(ctx);
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore(state => state.openConfigDialog);
    const mode = node.metadata?.generationMode ?? "image";
    useSystemChannelStore();
    const config = buildGenerationConfig(globalConfig, node, mode);
    const prompt = node.metadata?.composerContent ?? node.metadata?.prompt ?? "";
    const counts = { text: 0, image: 0, video: 0, audio: 0 };
    for (const input of resources) counts[input.type]++;
    const canGenerate = Boolean(prompt.trim()) || (mode === "audio" ? counts.text > 0 : mode === "text" ? counts.text + counts.image > 0 : resources.length > 0);
    const isRunning = ctx.isGenerating;
    const generationDisabled = !isRunning && !canGenerate;
    const append = mode === "image" && Boolean(getConfigImageOutput(node.id, snapshot.nodes, snapshot.connections));
    const patchVideo = (key: string, value: string) => update({ [{ videoSize: "size", videoSeconds: "seconds", videoGenerateAudio: "generateAudio", videoWatermark: "watermark" }[key] ?? key]: value });
    const run = () => {
        const request = isRunning
            ? ctx.commands.execute(nodeStop, { nodeId: node.id, confirm: true }, { scope: ctx.scope })
            : ctx.commands.execute(nodeGenerate, { nodeId: node.id, mode, prompt }, { scope: ctx.scope });
        void request.catch(error => { if (!isNodeGenerationStopped(error)) report(error); });
    };
    const settingsClass = "!h-8 !max-w-full !rounded-full !px-2";
    return <div className="flex h-full w-full flex-col px-3 pb-3 pt-7 text-sm" style={{ color: theme.node.text, zoom: nodeContentScale(node.width, node.height) }} onWheel={event => event.stopPropagation()}>
        <div className="mb-2 flex items-center justify-between gap-2">
            <span className="shrink-0 font-semibold">生成配置</span>
            <div className="flex rounded-md bg-black/5 p-0.5 dark:bg-white/10" role="group" aria-label="生成模式" onMouseDown={event => event.stopPropagation()}>
                {modes.map(([value, label, Icon]) => <button key={value} type="button" disabled={isRunning} aria-pressed={mode === value} className={`flex items-center gap-1 rounded px-1.5 py-1 text-xs ${mode === value ? "bg-black/10 dark:bg-white/15" : ""}`} onClick={() => update({ generationMode: value as CanvasGenerationMode, model: undefined })}><Icon className="size-3" />{label}</button>)}
            </div>
        </div>
        <div className="mb-2 flex flex-wrap gap-1 text-[11px]">
            {([["text", "提示词", "个"], ["image", "参考图", "张"], ["video", "参考视频", "个"], ["audio", "参考音频", "个"]] as const).map(([kind, label, unit]) => <span key={kind} className="rounded-md border px-1.5 py-1" style={{ borderColor: theme.node.stroke }}>{label} {counts[kind]} {unit}</span>)}
            <button type="button" className="flex items-center gap-1 rounded-md border px-1.5 py-1" style={{ borderColor: theme.node.stroke }} onMouseDown={event => event.stopPropagation()} onClick={ctx.openPanel}><Settings2 className="size-3" />组装提示词</button>
        </div>
        <div className="mb-2 grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2" onMouseDown={event => event.stopPropagation()}>
            <ModelPicker className="h-8 min-w-0 rounded-full" config={config} value={config.model} capability={mode} onChange={model => update({ model })} onMissingConfig={() => openConfigDialog(true)} fullWidth />
            {mode === "image" ? <CanvasImageSettingsPopover config={config} buttonClassName={settingsClass} onConfigChange={(key, value) => update(key === "count" ? { count: Number(value) || 1 } : { [key]: value })} />
                : mode === "video" ? <CanvasVideoSettingsPopover config={{ ...config, videoSize: config.size }} buttonClassName={settingsClass} onConfigChange={patchVideo} />
                : mode === "audio" ? <CanvasAudioSettingsPopover config={config} buttonClassName={settingsClass} onConfigChange={(key, value) => update({ [key]: value })} />
                : <CanvasTextSettingsPopover config={config} count={node.metadata?.textCount || 1} buttonClassName={settingsClass} onConfigChange={(_, reasoningEffort) => update({ reasoningEffort })} onCountChange={textCount => update({ textCount })} />}
        </div>
        <Button className="h-9 w-full rounded-lg disabled:border disabled:opacity-100" style={generationDisabled ? { background: theme.toolbar.activeBg, borderColor: theme.node.stroke, color: theme.node.faint } : undefined} variant={isRunning ? "destructive" : "default"} disabled={generationDisabled} onMouseDown={event => event.stopPropagation()} onClick={run}>{isRunning ? <Square className="size-3.5" /> : <Play className="size-3.5" />}{isRunning ? "停止生成" : append ? "追加生成" : "开始生成"}</Button>
    </div>;
}

export function ConfigComposer({ ctx, onClose }: CanvasNodePanelProps) {
    const { node, snapshot, inputs, theme, update, report } = useConfigNode(ctx);
    const prompt = node.metadata?.composerContent ?? node.metadata?.prompt ?? "";
    const pinned = Boolean(node.metadata?.panelPinned);
    const counts = { image: 0, text: 0, video: 0, audio: 0, group: 0 };
    const labels = { text: "文本", video: "参考视频", audio: "参考音频", group: "组" };
    const references = inputs.map((input): PromptChipReference => {
        const index = counts[input.type]++;
        return {
            id: input.nodeId,
            nodeId: input.nodeId,
            kind: input.type,
            title: input.title,
            label: input.type === "image" ? imageReferenceLabel(index) : `${labels[input.type]}${index + 1}`,
            promptToken: formatConfigReference(input.nodeId),
            active: true,
            signal: input.type === "group" ? ctx.scope.signal : input.signal,
            text: input.type === "text" ? input.text : undefined,
            storageKey: input.type === "image" ? input.image.storageKey : undefined,
            sourceUrl: input.type === "image" ? input.image.dataUrl : undefined,
        };
    });
    const pinLabel = pinned ? "取消固定面板" : "固定面板";
    const togglePin = async () => {
        await ctx.updateMetadata({ panelPinned: !pinned });
        if (pinned && !ctx.scope.signal.aborted) onClose();
    };
    return <div data-canvas-no-zoom className="relative rounded-2xl border p-3 shadow-2xl backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onMouseDown={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
        <div data-canvas-panel-heading className="mb-2 flex min-h-5 items-center gap-2">
            <span className="shrink-0 text-xs font-semibold">组装提示词</span>
            <span className="min-w-0 flex-1 truncate text-[11px] opacity-55">@ 引用已连接资产，发送前按当前连接重新编号</span>
            <button type="button" className="shrink-0 rounded p-0.5 opacity-65 hover:opacity-100" aria-label={pinLabel} title={pinLabel} aria-pressed={pinned} onClick={() => void togglePin().catch(report)}>
                {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
            </button>
        </div>
        <CanvasNodeReferenceBar nodeId={node.id} scope={ctx.scope} nodes={snapshot.nodes} connectedNodes={ctx.getUpstream()}
            onStartSelection={nodeId => { void hostActions.nodeSelectReferences({ nodeId }, ctx.scope.signal).catch(report); }}
            onDisconnect={(fromNodeId, toNodeId) => { void ctx.transact([{ type: "delete_connections", ids: ctx.getConnections().filter(edge => edge.fromNodeId === fromNodeId && edge.toNodeId === toNodeId).map(edge => edge.id) }]).catch(report); }} />
        <CanvasPromptChipInput value={prompt} references={references} onChange={composerContent => update({ composerContent })}
            ariaLabel="组装提示词内容" placeholder="输入提示词，按 @ 引用连接的图片、文本或组"
            className="thin-scrollbar min-h-28 max-h-72 w-full overscroll-contain rounded-xl px-3 py-2 text-sm leading-5" />
    </div>;
}
