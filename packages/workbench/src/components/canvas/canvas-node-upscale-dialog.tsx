import { useEffect, useState } from "react";
import { LoaderCircle, ZoomIn } from "lucide-react";
import type { ImageUpscaleParams } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { MAX_UPSCALE_LONG_EDGE, resolveUpscaleSize, upscaleTargets } from "@workbench/lib/canvas/canvas-image-data";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import { startUpscale } from "@workbench/stores/canvas/use-upscale-job-store";
import { formatUpscaleTime, readUpscaleEstimate, upscaleWork } from "@workbench/lib/canvas/upscale-estimate";
import { readMediaBlob } from "@workbench/services/file-storage";
import type { CanvasVideoTool } from "@workbench/stores/canvas/use-canvas-video-tool-store";
import { CanvasDialog } from "./canvas-dialog";
import { CanvasSegments } from "./canvas-segments";
import type { ImageNodeEditorProps } from "./use-image-node-edits";
import { formatVideoTime } from "./video-tool-media";

type Props = (ImageNodeEditorProps & { video?: never }) | { video: CanvasVideoTool; nodeId: string; open: boolean; onClose: () => void };
const algorithms = [
    { value: "high", label: "高清插值" },
    { value: "bilinear", label: "双线性" },
    { value: "nearest", label: "最近邻" },
] as const;

export function CanvasNodeUpscaleDialog(props: Props & { session: CanvasSession }) {
    const { video, nodeId, open, onClose } = props;
    const [url, setUrl] = useState("");
    const [info, setInfo] = useState<{ width: number; height: number; duration: number }>();
    const [failedPreview, setFailedPreview] = useState<string>();
    const [estimate, setEstimate] = useState<Awaited<ReturnType<typeof readUpscaleEstimate>>>();
    const [error, setError] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [mode, setMode] = useState<ImageUpscaleParams["mode"]>("standard");
    const [algorithm, setAlgorithm] = useState<ImageUpscaleParams["algorithm"]>("high");
    const [target, setTarget] = useState<(typeof upscaleTargets)[number]["value"]>();
    const source = props.video ? info : props.image;
    const longEdge = source ? Math.max(source.width, source.height) : 0;
    const targetLongEdge = target && target > longEdge ? target : upscaleTargets.find(item => item.value > longEdge)?.value ?? MAX_UPSCALE_LONG_EDGE;
    const output = source && targetLongEdge > longEdge ? resolveUpscaleSize(source.width, source.height, targetLongEdge, Boolean(video)) : null;
    const ai = mode === "ai";
    const title = video ? "视频放大" : "图片放大";

    useEffect(() => {
        if (!video) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([video.controller.signal, controller.signal]);
        let preview = "";
        void readMediaBlob(video.source.storageKey, video.source.url, { signal }).then(blob => {
            signal.throwIfAborted();
            preview = URL.createObjectURL(blob);
            setUrl(preview);
        }).catch(() => { if (!signal.aborted) setError("无法读取原视频"); });
        return () => { controller.abort(); if (preview) URL.revokeObjectURL(preview); };
    }, [video]);

    const duration = info && Number.isFinite(info.duration) && info.duration > 0 ? info.duration : undefined;
    useEffect(() => {
        if (!source || (!ai && !video) || longEdge >= targetLongEdge) return;
        let active = true;
        const work = upscaleWork(source, targetLongEdge, ai, Boolean(video), duration);
        void readUpscaleEstimate(work).then(value => { if (active) setEstimate(value); }).catch(() => {});
        return () => { active = false; };
    }, [source, ai, video, duration, longEdge, targetLongEdge]);

    async function confirm() {
        if (!source || !output || submitting) return;
        setError("");
        setSubmitting(true);
        try {
            if (props.video) {
                const { checkVideoEncoder } = await import("@infinite-canvas/video-runtime/upscale-video");
                await checkVideoEncoder(output);
                props.video.controller.signal.throwIfAborted();
            } else props.scope.signal.throwIfAborted();
            startUpscale(props.session, { sourceId: nodeId, slotId: props.video ? undefined : props.slotId, width: source.width, height: source.height, duration, mode, targetLongEdge, algorithm });
            onClose();
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "无法开始放大");
            setSubmitting(false);
        }
    }

    return <CanvasDialog title={title} open={open} onClose={onClose} width={820}>
        <div className="generation-workspace-controls mt-5 grid gap-6 md:grid-cols-[minmax(260px,1fr)_360px]">
            <div>
                <div className="grid min-h-64 place-items-center overflow-hidden rounded-lg bg-muted">
                    {props.video ? url && <video className="max-h-80 w-full object-contain" src={url} controls playsInline muted preload="metadata"
                        onLoadedMetadata={({ currentTarget: v }) => setInfo({ width: v.videoWidth, height: v.videoHeight, duration: v.duration })}
                        onError={() => { setInfo(undefined); setError("视频无法解码，请检查文件格式"); }} />
                        : props.dataUrl && props.dataUrl !== failedPreview && source
                            ? <img src={props.dataUrl} alt="原图预览" className="max-h-80 max-w-full object-contain" draggable={false} onError={() => setFailedPreview(props.dataUrl)} />
                            : <Button variant="outline" disabled={props.loadingPreview} onClick={props.onLoadPreview}>{props.loadingPreview && <LoaderCircle className="size-4 animate-spin" />}加载图片预览</Button>}
                </div>
                <div className="mt-3 flex justify-between text-sm text-muted-foreground">
                    <span>{video ? "原视频" : "原图"} · {source ? `${source.width} × ${source.height} px` : "等待读取"}</span>
                    {duration && <span>{formatVideoTime(duration)}</span>}
                </div>
            </div>
            <fieldset disabled={submitting} className="min-w-0 space-y-5 text-sm">
                <div className="space-y-2"><div>放大类型</div>
                    <CanvasSegments<typeof mode> label="放大类型" block value={mode} options={[{ value: "standard", label: "普通放大" }, { value: "ai", label: "AI 超分" }]} onChange={value => { setMode(value); setEstimate(undefined); setError(""); }} />
                </div>
                <div className="space-y-2"><div>目标分辨率</div>
                    <CanvasSegments<typeof targetLongEdge> label="目标分辨率" block value={targetLongEdge} options={upscaleTargets.map(item => ({ ...item, disabled: !source || longEdge >= item.value }))} onChange={value => { setTarget(value); setEstimate(undefined); setError(""); }} />
                </div>
                {!ai && !video && <div className="space-y-2"><div>放大算法</div>
                    <CanvasSegments<typeof algorithm> label="放大算法" block value={algorithm} options={algorithms} onChange={setAlgorithm} />
                </div>}
                {output && <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 border-t pt-3 text-right tabular-nums [&>dt]:text-left [&>dt]:text-muted-foreground">
                    <dt>输出尺寸</dt><dd className="font-medium">{output.width} × {output.height} px</dd>
                    {ai && <><dt>处理方式</dt><dd>{estimate?.backend ? `上次使用本地 ${estimate.backend}` : "本地 GPU 优先，CPU 备用"}</dd></>}
                    {(ai || video) && <><dt>预计耗时</dt><dd>{estimate?.seconds ? `约 ${formatUpscaleTime(estimate.seconds)}` : "首次处理后可预估耗时"}</dd></>}
                </dl>}
                {source && !output && <p role="status">素材已达到 8K，无需放大。</p>}
                {output && (ai || video) && <p className="text-xs leading-5 text-muted-foreground">
                    {ai && video ? "逐帧超分可能耗时较长，画面可能有轻微闪烁。" : ai ? "AI 超分需要时间，分辨率越高，处理越久。" : "视频放大需要重新编码，可能耗时较长。"}
                    可在后台处理，期间请勿关闭画布。预计耗时不含排队时间。
                </p>}
                {error && <p role="alert" className="text-destructive">{error}</p>}
            </fieldset>
        </div>
        <div className="mt-5 flex justify-end">
            <Button disabled={!output || submitting} onClick={() => void confirm()}>
                {submitting ? <LoaderCircle className="size-4 animate-spin" /> : <ZoomIn className="size-4" />}{ai ? "开始超分" : "开始放大"}
            </Button>
        </div>
    </CanvasDialog>;
}
