import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowDown, ArrowUp, Pause, Play, X } from "lucide-react";
import { Slider } from "radix-ui";
import type { CanvasNodePanelProps } from "@infinite-canvas/plugin-sdk";
import { canvasImportMedia } from "@infinite-canvas/plugin-sdk/builtin";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { readRecipe, videoSources, type VideoEditRecipe } from "../lib/recipe";

export function VideoEditDialog({ ctx, onClose }: CanvasNodePanelProps) {
    useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const nodes = videoSources(ctx.getUpstream());
    const saved = readRecipe(ctx.node.metadata?.videoEditRecipe);
    const [kind, setKind] = useState<"trim" | "merge">(saved?.kind ?? "trim");
    const [ids, setIds] = useState(saved?.ids ?? nodes.map(node => node.id).slice(0, 1));
    const [start, setStart] = useState(saved?.range?.start ?? 0);
    const [end, setEnd] = useState(saved?.range?.end ?? 0);
    const [duration, setDuration] = useState(0);
    const [url, setUrl] = useState("");
    const [playing, setPlaying] = useState(false);
    const [phase, setPhase] = useState<string | null>(null);
    const [error, setError] = useState("");
    const player = useRef<HTMLVideoElement>(null);
    const job = useRef<AbortController | null>(null);
    const source = nodes.find(node => node.id === ids[0]);
    const selected = ids.map(id => nodes.find(node => node.id === id));
    const validRange = duration > 0 && Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start && end <= duration;
    const ready = kind === "trim" ? Boolean(source && url && validRange) : ids.length >= 2 && selected.every(Boolean);
    const busy = phase !== null;

    useEffect(() => () => job.current?.abort(), []);
    useEffect(() => {
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, ctx.scope.signal]);
        let objectUrl = "";
        setUrl("");
        setDuration(0);
        setPlaying(false);
        if (source) void ctx.media.read(source.metadata?.storageKey, source.metadata?.content, signal).then(blob => {
            signal.throwIfAborted();
            objectUrl = URL.createObjectURL(blob);
            setUrl(objectUrl);
        }).catch(reason => { if (!signal.aborted) setError(reason instanceof Error ? reason.message : "无法读取预览素材"); });
        return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
    }, [source?.id, source?.metadata?.storageKey, source?.metadata?.content, ctx.scope.signal]);

    useEffect(() => {
        if (!playing || !validRange || kind !== "trim") return;
        let frame = 0;
        const tick = () => {
            const video = player.current;
            if (video && !video.paused && (video.currentTime >= end || video.currentTime < start)) video.currentTime = start;
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [playing, start, end, validRange, kind]);

    function close() { job.current?.abort(); onClose(); }
    function seek(value: number) {
        const video = player.current;
        if (video && Number.isFinite(value) && duration) { video.pause(); video.currentTime = Math.max(0, Math.min(duration, value)); }
    }
    function preview() {
        const video = player.current;
        if (!video) return;
        if (!video.paused) return video.pause();
        if (kind === "trim") video.currentTime = start;
        void video.play().catch(() => setError("浏览器无法播放此视频"));
    }
    function move(index: number, offset: number) {
        const next = [...ids];
        [next[index], next[index + offset]] = [next[index + offset], next[index]];
        setIds(next);
    }
    async function submit() {
        if (!ready || job.current) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, ctx.scope.signal]);
        job.current = controller;
        setError("");
        setPhase("读取素材");
        player.current?.pause();
        try {
            const recipe: VideoEditRecipe = { kind, ids: kind === "trim" ? ids.slice(0, 1) : ids };
            if (kind === "trim") recipe.range = { start, end };
            const blobs: Blob[] = [];
            for (const id of recipe.ids) {
                const node = videoSources(ctx.getUpstream()).find(node => node.id === id);
                if (!node) throw new Error("素材已移除，请重新选择");
                blobs.push(await ctx.media.read(node.metadata?.storageKey, node.metadata?.content, signal));
                signal.throwIfAborted();
            }
            const { editCanvasVideo } = await import("../lib/engine");
            const result = await editCanvasVideo(kind === "trim" ? { kind, source: blobs[0], start, end } : { kind, sources: blobs }, signal,
                value => setPhase(value === "loading" ? "加载编码器" : "编码视频"));
            signal.throwIfAborted();
            setPhase("保存配方");
            await ctx.updateMetadata({ videoEditRecipe: recipe });
            signal.throwIfAborted();
            setPhase("导入画布");
            await ctx.commands.execute(canvasImportMedia, {
                sourceNodeId: ctx.node.id,
                files: [new File([result], `${kind === "trim" ? "裁剪视频" : "合并视频"}.mp4`, { type: "video/mp4" })],
            }, { scope: ctx.scope, signal });
            signal.throwIfAborted();
            onClose();
        } catch (reason) {
            if (!signal.aborted) setError(reason instanceof Error ? reason.message : "视频导出失败");
        } finally {
            if (job.current === controller) { job.current = null; setPhase(null); }
        }
    }

    return <section className="mx-auto flex h-full max-w-3xl flex-col gap-4 overflow-y-auto p-6" style={{ color: ctx.theme.node.text, background: ctx.theme.toolbar.panel }} data-canvas-shortcuts-ignore
        onKeyDown={event => {
            if (event.key === "Escape") { event.preventDefault(); close(); }
            if (event.key === " " && !event.repeat && !busy && event.target === event.currentTarget) { event.preventDefault(); preview(); }
        }} tabIndex={0}>
        <header className="flex items-center justify-between"><h2 className="text-lg font-semibold">视频剪辑</h2><Button variant="ghost" aria-label="关闭" onClick={close}><X size={16} /></Button></header>
        <fieldset disabled={busy} className="flex gap-3"><legend className="sr-only">剪辑模式</legend>{(["trim", "merge"] as const).map(value => <label key={value}><input type="radio" name={`${ctx.node.id}-mode`} checked={kind === value} onChange={() => setKind(value)} /> {value === "trim" ? "区间裁剪" : "顺序合并"}</label>)}</fieldset>
        {!nodes.length && <p>请把视频节点连接到此节点。</p>}
        {kind === "trim" ? <label>选择视频<select className="ml-3 bg-transparent" disabled={busy} value={source?.id ?? ""} onChange={event => { setIds([event.target.value]); setStart(0); setEnd(0); setError(""); }}><option value="" disabled>请选择上游视频</option>{nodes.map(node => <option key={node.id} value={node.id}>{node.title || "视频"}</option>)}</select></label> : <>
            <ol className="space-y-2">{selected.map((node, index) => <li key={ids[index]} className="flex items-center gap-2"><span className="flex-1">{index + 1}. {node?.title || (node ? "视频" : "素材已移除")}</span>
                <Button variant="ghost" aria-label="上移" disabled={busy || index === 0} onClick={() => move(index, -1)}><ArrowUp size={16} /></Button>
                <Button variant="ghost" aria-label="下移" disabled={busy || index === ids.length - 1} onClick={() => move(index, 1)}><ArrowDown size={16} /></Button>
                <Button variant="ghost" aria-label="移除" disabled={busy} onClick={() => setIds(ids.filter((_, i) => i !== index))}><X size={16} /></Button></li>)}</ol>
            <select aria-label="添加上游视频" className="bg-transparent" disabled={busy} value="" onChange={event => setIds([...ids, event.target.value])}><option value="" disabled>添加上游视频</option>{nodes.filter(node => !ids.includes(node.id)).map(node => <option key={node.id} value={node.id}>{node.title || "视频"}</option>)}</select>
            <p className="text-sm">至少两段；按列表顺序合并，尺寸取首段，其他片段等比补边；缺少音轨时补静音。</p>
        </>}
        {url && <video ref={player} key={url} src={url} playsInline controls={kind === "merge"} className="max-h-72 w-full object-contain" onLoadedMetadata={event => {
            const value = event.currentTarget.duration;
            if (!Number.isFinite(value) || value <= 0) { setError("无法读取视频时长"); return; }
            setDuration(value);
            setEnd(current => current > 0 ? current : value);
        }} onError={() => { setDuration(0); setError("浏览器不支持此视频预览"); }} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => {
            if (kind === "trim" && validRange && player.current) { player.current.currentTime = start; void player.current.play().catch(() => setPlaying(false)); }
        }} />}
        {kind === "trim" && <>
            <Slider.Root className="relative flex h-6 items-center" min={0} max={duration || 1} step={0.001} minStepsBetweenThumbs={1} value={[start, end]} disabled={!duration || busy} onValueChange={([a, b]) => { seek(a !== start ? a : b); setStart(a); setEnd(b); }}>
                <Slider.Track className="relative h-1 flex-1 rounded" style={{ background: ctx.theme.node.stroke }}><Slider.Range className="absolute h-full" style={{ background: ctx.theme.node.text }} /></Slider.Track>
                {["起点", "终点"].map(label => <Slider.Thumb key={label} aria-label={label} className="block size-3 rounded-full border" style={{ background: ctx.theme.toolbar.panel, borderColor: ctx.theme.node.text }} />)}
            </Slider.Root>
            <div className="flex items-end gap-3">{(["start", "end"] as const).map(key => <label key={key} className="grid gap-1">{key === "start" ? "起点（秒）" : "终点（秒）"}<Input type="number" step="0.001" min={0} max={duration} disabled={busy || !duration} value={key === "start" ? start : end} onChange={event => { const value = Number(event.target.value); if (key === "start") setStart(value); else setEnd(value); seek(value); }} /></label>)}
                <Button variant="ghost" disabled={busy || !validRange} onClick={preview}>{playing ? <Pause size={16} /> : <Play size={16} />}预览</Button></div>
            <p role="status">{validRange ? `选中 ${(end - start).toFixed(3)} 秒` : "请选择有效的起止区间"}</p>
        </>}
        {error && <p role="alert">{error}</p>}
        {phase && <p role="status">{phase}…</p>}
        <footer className="mt-auto flex justify-end gap-2"><Button variant="ghost" onClick={close}>取消</Button><Button variant="ghost" disabled={!ready || busy} onClick={() => void submit()}>导出 MP4 到画布</Button></footer>
    </section>;
}
