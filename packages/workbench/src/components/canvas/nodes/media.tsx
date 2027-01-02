import { executeNodeGeneration } from "@workbench/lib/canvas/host-actions";
import { nodeContentScale } from "@workbench/lib/canvas/canvas-node-size";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { Music2, RefreshCw, Video } from "lucide-react";
import type { CanvasNodeContentProps } from "@infinite-canvas/plugin-sdk";
import { canvasApply, nodeRetry, nodeStop } from "@infinite-canvas/plugin-sdk/builtin";
import { CanvasNodeType } from "@infinite-canvas/shared/canvas/schema/canvas";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { MediaPlayer } from "@workbench/components/media-player";
import { readNodeResource } from "@workbench/lib/canvas/node-registry";
import { mediaResultFields } from "@workbench/lib/canvas/node-media-results";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { UpscaleProgress } from "./upscale-progress";
import { useVideoTrimJobStore } from "@workbench/stores/canvas/use-video-trim-job-store";

export function MediaContent({ ctx }: CanvasNodeContentProps) {
    const { node, theme } = ctx;
    const trimJob = useVideoTrimJobStore(state => state.jobs[node.id]);
    const metadata = node.metadata;
    const resource = readNodeResource(node, "render", ctx.scope);
    const playable = resource && (resource.kind === "video" || resource.kind === "audio") && (resource.storageKey || resource.url) ? resource : undefined;
    const loading = metadata?.status === "loading";
    const failed = metadata?.status === "error";
    const paused = metadata?.webVideoTask?.paused;
    const retry = () => {
        void executeNodeGeneration(ctx, nodeRetry, { nodeId: node.id }).catch((error) => {
            if (!ctx.scope.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
        });
    };
    if (!playable && loading && metadata?.upscale) return <UpscaleProgress ctx={ctx} />;
    if (!playable && loading) return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.activeStroke }}>
            <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
            <span className="text-[10px] tracking-[0.2em]">{trimJob ? `${trimJob.phase} ${Math.round(trimJob.progress * 100)}%` : "生成中"}</span>
            {trimJob && <button type="button" className="rounded px-2 py-1 text-xs hover:bg-accent" onClick={(event) => { event.stopPropagation(); void executeNodeGeneration(ctx, nodeStop, { nodeId: node.id, confirm: false }); }} onMouseDown={(event) => event.stopPropagation()}>取消</button>}
        </div>
    );
    if (!playable && failed) return (
        <div className="flex max-w-[260px] flex-col items-center gap-3 px-5 text-center">
            <div className="text-xs leading-5 text-red-300">{metadata?.errorDetails || "生成失败"}</div>
            <button
                type="button"
                className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                onClick={(event) => {
                    event.stopPropagation();
                    retry();
                }}
                onMouseDown={(event) => event.stopPropagation()}
            >
                <RefreshCw className="size-3.5" />
                {metadata?.tasks?.length || metadata?.webVideoTask ? "查询原任务" : "重试"}
            </button>
        </div>
    );
    const video = node.type === CanvasNodeType.Video;
    if (!playable) return (
        <div className={`flex h-full w-full flex-col items-center justify-center ${video ? "gap-3" : "gap-2"}`} style={{ color: theme.node.placeholder, zoom: nodeContentScale(node.width, node.height) }}>
            {video ? <Video className="size-7 opacity-35" /> : <Music2 className="size-7 opacity-35" />}
            <span className="text-sm">{video ? "空视频节点" : "空音频节点"}</span>
        </div>
    );
    const source = { kind: video ? "video" as const : "audio" as const, storageKey: playable.storageKey, url: playable.url, signal: playable.signal };
    const canvas = { projectId: ctx.getSnapshot().projectId, nodeId: node.id, contributionId: playable.contributionId };
    const results = metadata?.mediaResults ?? [];
    const label = video ? "视频" : "音频";
    const selectResult = (id: string) => {
        const current = ctx.getNode(node.id)?.metadata;
        const result = current?.mediaResults?.find((item) => item.id === id);
        if (!result || id === current?.primaryMediaId) return;
        void ctx.commands.execute(canvasApply, { ops: [{ type: "update_node", id: node.id, metadata: { ...mediaResultFields(result), primaryMediaId: id } }] }, { scope: ctx.scope })
            .catch((error) => { if (!ctx.scope.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); });
    };
    const resultSelect = results.length > 1 && <Select value={metadata?.primaryMediaId} onValueChange={selectResult}>
        <SelectTrigger aria-label={`切换${label}结果`} className="h-6 border-0 bg-transparent px-2 text-xs shadow-none hover:bg-accent"><SelectValue /></SelectTrigger>
        <SelectContent>{results.map((result, index) => <SelectItem key={result.id} value={result.id}>{label} {index + 1} / {results.length}</SelectItem>)}</SelectContent>
    </Select>;
    const generationStatus = loading ? <span role="status" className="truncate text-xs">生成中</span> : (failed || paused) &&
        <button type="button" className="flex min-w-0 items-center gap-1 rounded px-1 text-xs hover:bg-accent" aria-label={metadata?.webVideoTask || metadata?.tasks?.length ? "查询原任务" : "重试"} title={metadata?.errorDetails} onClick={(event) => { event.stopPropagation(); retry(); }}>
            <RefreshCw className="size-3 shrink-0" /><span className="truncate">{paused ? "查询原任务" : metadata?.errorDetails || "生成失败"}</span>
        </button>;
    const controls = (resultSelect || generationStatus) && <div className={video ? "absolute inset-x-2 top-2 z-10 flex items-center justify-end gap-1 rounded px-1 py-0.5" : "ml-auto flex min-w-0 items-center gap-1"}
        style={video ? { background: theme.toolbar.panel, color: theme.toolbar.activeText } : undefined}
        onMouseDown={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
        {generationStatus}{resultSelect}
    </div>;
    const player = <MediaPlayer key={source.storageKey || source.url} source={source} read={ctx.media.read} canvas={canvas} className={video ? "h-full w-full rounded-[18px] bg-black object-contain" : "w-full"} />;
    if (video) return <div className="relative h-full w-full">{player}{controls}</div>;
    return <div className="flex h-full w-full flex-col justify-center gap-2 px-4" style={{ background: theme.node.fill, color: theme.node.text }}>
        <div className="flex min-w-0 items-center gap-2 text-sm"><Music2 className="size-4 shrink-0 opacity-70" /><span className="opacity-70">音频</span>{controls}</div>
        {player}
    </div>;
}
