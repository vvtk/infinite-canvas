import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FileAudio, Film, ImageIcon, PanelLeftClose, Plus } from "lucide-react";
import { formatTime, type TimelineAsset } from "@infinite-canvas/video-runtime/timeline";
import { canvasAssets, type CanvasAsset } from "../lib/media";
import { useEditor, useTransport } from "./editor-context";
import { ToolButton } from "./tool-button";

function AssetCard({ asset, source }: { asset?: TimelineAsset; source?: CanvasAsset }) {
    const editor = useEditor();
    const ref = useRef<HTMLButtonElement>(null);
    const [url, setUrl] = useState("");
    const [pending, setPending] = useState(false);
    const busy = useTransport(value => value.busy);
    const kind = asset?.kind ?? source!.kind;
    const name = asset?.name ?? source!.name;
    const used = new Set([...editor.timeline.visual, ...editor.timeline.audio].map(clip => clip.assetId));
    const added = editor.timeline.assets.some(item => used.has(item.id) && (source ? item.sourceId === source.id : item.id === asset?.id));
    useEffect(() => {
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, editor.ctx.scope.signal]);
        let resource = "";
        const observer = new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting)) return;
            observer.disconnect();
            const load = asset ? editor.read(asset, signal) : kind === "image" ? editor.ctx.images.read(source?.storageKey, source?.url, signal) : editor.ctx.media.read(source?.storageKey, source?.url, signal);
            void load.then(blob => { signal.throwIfAborted(); resource = URL.createObjectURL(blob); setUrl(resource); }).catch(reason => { if (!signal.aborted) editor.report(reason); });
        });
        if (ref.current) observer.observe(ref.current);
        return () => { observer.disconnect(); controller.abort(); if (resource) URL.revokeObjectURL(resource); };
    }, [asset?.slot, source?.id, editor.ctx.scope.signal]);
    const Icon = kind === "image" ? ImageIcon : kind === "video" ? Film : FileAudio;
    return <button ref={ref} className="ve-asset" title={name} aria-label={`将${name}添加到时间线`} disabled={busy || pending} onClick={() => {
        if (asset) editor.append(asset);
        else { setPending(true); void editor.addSource(source!).catch(editor.report).finally(() => setPending(false)); }
    }}>
        {url && kind === "image" ? <img src={url} alt={name} /> : url && kind === "video" ? <video src={url} muted playsInline preload="metadata" /> : <span className="ve-kind"><Icon size={28} /></span>}
        {added && <span className="ve-badge">已添加</span>}
        {pending ? <span className="ve-duration">读取中…</span> : kind !== "image" && (asset?.duration ?? source?.duration) ? <span className="ve-duration">{formatTime((asset?.duration ?? source?.duration)!)}</span> : null}
    </button>;
}

export function AssetLibrary({ width, onResize, onHide }: { width: number; onResize(event: React.PointerEvent): void; onHide(): void }) {
    const { ctx, timeline, addFile, report } = useEditor();
    useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const [tab, setTab] = useState("imported");
    const [filter, setFilter] = useState("all");
    const [importing, setImporting] = useState(false);
    const busy = useTransport(value => value.busy);
    const input = useRef<HTMLInputElement>(null);
    const sources = canvasAssets(ctx.getNodes());
    return <aside className="ve-library" style={{ width }} aria-label="素材库">
        <div className="ve-library-tabs" role="tablist" aria-label="资产">
            <button role="tab" className="ve-button" aria-selected={tab === "imported"} onClick={() => setTab("imported")}>已导入资产</button>
            <button role="tab" className="ve-button" aria-selected={tab === "canvas"} onClick={() => setTab("canvas")}>画布资产</button>
            <ToolButton label="隐藏资产库" onClick={onHide} className="ml-auto"><PanelLeftClose size={15} /></ToolButton>
        </div>
        <div className="ve-filter" role="tablist" aria-label="素材类型">
            {[["all", "全部"], ["image", "图片"], ["video", "视频"], ["audio", "音频"]].map(([value, label]) => <button key={value} role="tab" className="ve-button" aria-selected={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
            <button className="ve-button ve-import" disabled={busy || importing} onClick={() => input.current?.click()}><Plus size={13} />{importing ? "导入中" : "导入"}</button>
        </div>
        <input ref={input} hidden type="file" multiple accept="image/*,video/*,audio/*" onChange={event => {
            const files = [...event.target.files ?? []];
            event.target.value = "";
            setImporting(true);
            void (async () => { for (const file of files) await addFile(file); })().catch(report).finally(() => setImporting(false));
        }} />
        <div className="ve-assets">
            {tab === "imported" ? timeline.assets.filter(asset => filter === "all" || asset.kind === filter).map(asset => <AssetCard key={asset.id} asset={asset} />) : sources.filter(source => filter === "all" || source.kind === filter).map(source => <AssetCard key={source.id} source={source} />)}
            {!(tab === "imported" ? timeline.assets : sources).some(asset => filter === "all" || asset.kind === filter) && <p className="ve-empty">{tab === "imported" ? "导入素材，或从画布资产添加" : "画布中还没有此类素材"}</p>}
        </div>
        <div role="separator" aria-label="调整素材面板宽度" aria-orientation="vertical" tabIndex={0} className="ve-resize-x" onPointerDown={onResize} />
    </aside>;
}
