import type { CanvasNodeContentProps } from "@infinite-canvas/plugin-sdk";
import { nodeRetry, nodeStop } from "@infinite-canvas/plugin-sdk/builtin";
import { executeNodeGeneration } from "@workbench/lib/canvas/host-actions";
import { formatUpscaleTime } from "@workbench/lib/canvas/upscale-estimate";
import { useUpscaleJobStore } from "@workbench/stores/canvas/use-upscale-job-store";

export function UpscaleProgress({ ctx }: CanvasNodeContentProps) {
    const { node, theme } = ctx;
    const job = useUpscaleJobStore(state => state.jobs[node.id]);
    // 撤销删除或重做创建会还原节点快照，但不会重启之前的 Worker。
    if (!job) return <div className="flex h-full flex-col items-center justify-center gap-3 text-sm" style={{ color: theme.node.text }}>
        放大任务已中断
        <button type="button" className="rounded px-3 py-1 hover:bg-accent" onMouseDown={e => e.stopPropagation()} onClick={e => {
            e.stopPropagation();
            void executeNodeGeneration(ctx, nodeRetry, { nodeId: node.id });
        }}>重试</button>
    </div>;
    const estimating = !job.ahead && (node.type === "video" || node.metadata?.upscale?.mode === "ai") && (job.progress ?? 0) < 1 && job.phase !== "保存中";
    return <div className="flex h-full w-full flex-col items-center justify-center gap-3 text-sm" style={{ color: theme.node.text }}>
        <strong>{node.title}</strong>
        {job.progress !== undefined && <div className="flex w-2/3 items-center gap-3 text-xs tabular-nums">
            <progress className="h-1.5 min-w-0 flex-1" style={{ accentColor: theme.node.activeStroke }} aria-label="放大进度" value={job.progress} max={1} />
            {Math.floor(job.progress * 100)}%
        </div>}
        <span role="status">{job.ahead ? `排队中 · 前方 ${job.ahead} 个任务` : job.phase}</span>
        {estimating && <span className="text-xs tabular-nums">{job.remaining ? `预计剩余 ${formatUpscaleTime(job.remaining)}` : "正在估算…"}</span>}
        {job.backend && <span className="text-xs opacity-70">本地 {job.backend}{job.backend === "CPU" && " · 处理可能较慢"}</span>}
        <button type="button" className="rounded px-3 py-1 hover:bg-accent" onMouseDown={e => e.stopPropagation()} onClick={e => {
            e.stopPropagation();
            void executeNodeGeneration(ctx, nodeStop, { nodeId: node.id, confirm: false });
        }}>取消</button>
    </div>;
}
