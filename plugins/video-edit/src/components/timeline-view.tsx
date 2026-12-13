import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Upload, FolderOpen, Maximize2, Pause, Play, Plus, Redo2, Scissors, Trash2, Type, Undo2, Volume2, VolumeX, ZoomIn, ZoomOut, PanelLeft, Magnet } from "lucide-react";
import { clipDuration, formatTime, timelineDuration, visualSegments, type MediaClip, type TextClip } from "@infinite-canvas/video-runtime/timeline";
import { addText, importSrt, moveClip, removeClip, resizeClip, snapTime, splitClip, textRows, trimAtPlayhead, zoomTimeline } from "../lib/timeline";
import { DropdownMenu, Popover } from "radix-ui";
import { togglePlayback, useEditor, useTransport } from "./editor-context";
import { ToolButton } from "./tool-button";
import { MediaStrip } from "./media-strip";
import { ExportControl } from "./export-control";

function AddMedia({ left }: { left: number }) {
    const editor = useEditor();
    const busy = useTransport(value => value.busy);
    const focusLibrary = useRef(false);
    const itemClass = "flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 outline-none focus:bg-accent";
    return <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild><button className="ve-button ve-add" style={{ left }} aria-label="添加素材到时间线" disabled={busy}><Plus size={22} /></button></DropdownMenu.Trigger>
        <DropdownMenu.Portal><DropdownMenu.Content className="z-[100] w-48 rounded-xl border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md" side="top" sideOffset={6} onCloseAutoFocus={event => { if (focusLibrary.current) event.preventDefault(); focusLibrary.current = false; }}>
            <DropdownMenu.Item className={itemClass} disabled={editor.importing} onSelect={editor.openFiles}><Upload size={16} />本地上传</DropdownMenu.Item>
            <DropdownMenu.Item className={itemClass} onSelect={() => {
                focusLibrary.current = true;
                editor.session.setTransport({ libraryRequested: true, playing: false });
                if (editor.compact) editor.ctx.openPanel();
            }}><FolderOpen size={16} />从资产库添加</DropdownMenu.Item>
        </DropdownMenu.Content></DropdownMenu.Portal>
    </DropdownMenu.Root>;
}

function ClipVolume({ clip }: { clip: MediaClip }) {
    const { session } = useEditor();
    const [volume, setVolume] = useState(clip.volume);
    const update = (patch: Partial<MediaClip>) => {
        const current = session.getSnapshot().timeline;
        const replace = <T extends MediaClip>(item: T) => item.id === clip.id ? { ...item, ...patch } : item;
        if (!session.getTransport().busy) session.commit({ ...current, audio: current.audio.map(replace), visual: current.visual.map(replace) });
    };
    return <Popover.Root onOpenChange={open => { if (open) setVolume(clip.volume); }}>
        <Popover.Trigger className="ve-button ve-icon" aria-label="片段音量" title="片段音量">{clip.muted ? <VolumeX size={15} /> : <Volume2 size={15} />}</Popover.Trigger>
        <Popover.Content side="top" className="ve-actions ve-volume" onEscapeKeyDown={event => event.stopPropagation()}>
            <ToolButton label={clip.muted ? "取消片段静音" : "静音片段"} onClick={() => update({ muted: !clip.muted })}>{clip.muted ? <VolumeX size={15} /> : <Volume2 size={15} />}</ToolButton>
            <input type="range" aria-label="调整片段音量" min={0} max={1} step={0.01} value={volume} onChange={event => setVolume(event.target.valueAsNumber)} onPointerUp={() => { if (volume !== clip.volume) update({ volume }); }} onBlur={() => { if (volume !== clip.volume) update({ volume }); }} />
            {Math.round(volume * 100)}%
        </Popover.Content>
    </Popover.Root>;
}

function Playhead({ zoom }: { zoom: number }) {
    const time = useTransport(value => value.time);
    return <div className="ve-playhead" style={{ left: 52 + time * zoom }} />;
}

export function TimelineTools({ onExport, onLibrary }: { onExport?: () => void; onLibrary?: () => void }) {
    const editor = useEditor();
    const { session, timeline, compact } = editor;
    const transport = useTransport();
    const srtInput = useRef<HTMLInputElement>(null);
    const media = [...timeline.visual, ...timeline.audio].find(item => item.id === transport.selected);
    const disabled = !transport.selected || transport.busy;
    function act(action: "split" | "left" | "right" | "delete") {
        if (!transport.selected || transport.busy) return;
        const current = session.getSnapshot().timeline;
        session.commit(action === "delete" ? removeClip(current, transport.selected) : action === "split" ? splitClip(current, transport.selected, transport.time) : trimAtPlayhead(current, transport.selected, transport.time, action));
    }
    const zoomTools = <div className="ve-zoom">
        {onLibrary && <ToolButton label="显示资产库" onClick={onLibrary}><PanelLeft size={15} /></ToolButton>}
        <ToolButton label={transport.snap ? "关闭自动吸附" : "开启自动吸附"} aria-pressed={transport.snap} onClick={() => session.setTransport({ snap: !transport.snap })}><Magnet size={15} /></ToolButton>
        <ToolButton label="缩小视图" onClick={() => session.setTransport({ zoom: Math.max(1, transport.zoom / 1.25) })}><ZoomOut size={15} /></ToolButton>
        <input type="range" aria-label="时间线缩放" min={1} max={2160} step={1} value={transport.zoom} onChange={event => session.setTransport({ zoom: Number(event.target.value) })} style={{ width: 80 }} />
        <ToolButton label="放大视图" onClick={() => session.setTransport({ zoom: Math.min(2160, transport.zoom * 1.25) })}><ZoomIn size={15} /></ToolButton>
    </div>;
    return <div className="ve-tools" role="toolbar" aria-label="时间线编辑工具">
        {!compact && <>
            <ToolButton label="撤销" disabled={!editor.canUndo || transport.busy} onClick={() => session.undo()}><Undo2 size={15} /></ToolButton>
            <ToolButton label="重做" disabled={!editor.canRedo || transport.busy} onClick={() => session.redo()}><Redo2 size={15} /></ToolButton>
        </>}
        <ToolButton label="分割" disabled={disabled} onClick={() => act("split")}><Scissors size={15} /></ToolButton>
        {!compact && <>
            <ToolButton label="向左剪裁" disabled={disabled} onClick={() => act("left")}><span style={{ display: "inline-flex", transform: "rotate(90deg)" }}><Scissors size={15} /></span></ToolButton>
            <ToolButton label="向右剪裁" disabled={disabled} onClick={() => act("right")}><span style={{ display: "inline-flex", transform: "rotate(-90deg)" }}><Scissors size={15} /></span></ToolButton>
        </>}
        <ToolButton label="删除片段" disabled={disabled} onClick={() => act("delete")}><Trash2 size={15} /></ToolButton>
        {!compact && !transport.busy && media && timeline.assets.some(asset => asset.id === media.assetId && asset.kind !== "image") && <ClipVolume key={media.id} clip={media} />}
        {!compact && <div className="ve-divider" />}
        <button className="ve-button" disabled={transport.busy} onClick={() => { const next = addText(session.getSnapshot().timeline, transport.time); session.commit(next); session.setTransport({ selected: next.text.at(-1)!.id }); }} aria-label="添加文本"><Type size={16} />{!compact && "添加文本"}</button>
        {!compact && <button className="ve-button" disabled={transport.busy} onClick={() => srtInput.current?.click()}>导入字幕</button>}
        <input ref={srtInput} type="file" accept=".srt" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void file.text().then(value => { editor.ctx.scope.signal.throwIfAborted(); const current = session.getSnapshot().timeline; session.commit({ ...current, text: [...current.text, ...importSrt(value)] }); }).catch(editor.report); }} />
        {compact ? <>
            <div className="ve-actions ve-node-playback">
                <ToolButton label={transport.playing ? "暂停时间线预览" : "播放时间线预览"} disabled={transport.busy || !timelineDuration(timeline)} onClick={() => togglePlayback(editor)}>{transport.playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}</ToolButton>
                <strong>{formatTime(transport.time, true)}</strong><span className="ve-muted">{formatTime(timelineDuration(timeline), true)}</span>
            </div>
            {zoomTools}
            <div className="ve-actions ve-node-actions">
                <ExportControl />
                <ToolButton label="全屏编辑" onClick={() => { session.setTransport({ playing: false }); editor.ctx.openPanel(); }}><Maximize2 size={16} /></ToolButton>
            </div>
        </> : zoomTools}
    </div>;
}

function ClipView({ clip, start, zoom, view, text }: { clip: MediaClip | TextClip; start: number; zoom: number; view: { left: number; width: number }; text?: boolean }) {
    const { timeline, session, compact, ctx } = useEditor();
    const selected = useTransport(value => value.selected === clip.id);
    const asset = timeline.assets.find(item => item.id === ("assetId" in clip ? clip.assetId : ""));
    const duration = "duration" in clip ? clip.duration : clipDuration(clip);
    const ref = useRef<HTMLDivElement>(null);
    const [drag, setDrag] = useState<{ left: number; width: number } | null>(null);
    function begin(event: React.PointerEvent) {
        if (session.getTransport().busy || event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const element = event.currentTarget as HTMLElement;
        const edge = (event.target as HTMLElement).dataset.edge as "left" | "right" | undefined;
        ref.current?.focus();
        const base = session.getSnapshot().timeline;
        const state = session.getTransport();
        session.setTransport({ selected: clip.id, playing: false });
        element.setPointerCapture(event.pointerId);
        const scale = compact ? ctx.scale : 1;
        const origin = event.clientX;
        let changed = false;
        let next = base;
        const move = (x: number) => {
            const delta = (x - origin) / scale / zoom;
            changed = changed || Math.abs(x - origin) > 1;
            const target = start + (edge === "right" ? duration : 0) + delta;
            const snapped = state.snap ? snapTime(base, target, zoom * scale, clip.id, state.time) : Math.max(0, Math.round(target * 30) / 30);
            const offset = snapped - start - (edge === "right" ? duration : 0);
            next = edge ? resizeClip(base, clip.id, edge, offset) : moveClip(base, clip.id, snapped);
            const item = [...next.visual, ...next.audio, ...next.text].find(item => item.id === clip.id)!;
            const length = "duration" in item ? item.duration : clipDuration(item);
            const visual = next.visual.some(item => item.id === clip.id);
            const position = edge ? visualSegments(next).find(item => item.clip.id === clip.id)?.start ?? (item as TextClip).start : visual ? snapped : (item as TextClip).start;
            setDrag({ left: 52 + position * zoom, width: length * zoom });
        };
        const finish = (cancelled: boolean) => {
            element.onpointermove = null;
            element.onpointerup = null;
            element.onpointercancel = null;
            setDrag(null);
            if (changed && !cancelled && !ctx.scope.signal.aborted) session.commit(next);
        };
        element.onpointermove = event => move(event.clientX);
        element.onpointerup = () => finish(false);
        element.onpointercancel = () => finish(true);
    }
    return <div ref={ref} tabIndex={0} className="ve-clip" role="option" aria-selected={selected} aria-label={`${text ? "文本" : asset?.name ?? "素材"}，${duration.toFixed(2)} 秒`} style={{ left: drag?.left ?? 52 + start * zoom, width: drag?.width ?? duration * zoom, zIndex: drag ? 6 : undefined }} onPointerDown={begin} onFocus={() => {
        const time = session.getTransport().time;
        session.setTransport({ selected: clip.id, ...(text && (time < start || time >= start + duration) ? { time: start, playing: false } : {}) });
    }}>
        {asset && "assetId" in clip && <MediaStrip asset={asset} clip={clip} zoom={zoom} visibleLeft={Math.max(0, view.left - 52 - start * zoom)} visibleWidth={view.width} />}
        {text || asset?.kind === "audio" ? <span className="ve-clip-name">{"text" in clip ? <><Type size={12} /><span>{clip.text || "空文本"}</span></> : asset?.name}</span> : null}
        {!text && <span className="ve-clip-time">{formatTime(duration)}</span>}
        {(["left", "right"] as const).map(edge => <span key={edge} className="ve-trim-handle" style={{ [edge]: 0 }} data-edge={edge} role="slider" aria-label={edge === "left" ? "片段起点" : "片段终点"} aria-valuenow={edge === "left" ? start : start + duration} tabIndex={selected ? 0 : -1} onKeyDown={event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault(); event.stopPropagation();
            if (!session.getTransport().busy) session.commit(resizeClip(session.getSnapshot().timeline, clip.id, edge, (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 1 : 1 / 30)));
        }} />)}
    </div>;
}

export function TimelineView({ height, onResize, onExport, onLibrary }: { height?: number; onResize?(event: React.PointerEvent): void; onExport?: () => void; onLibrary?: () => void }) {
    const { timeline, session, compact, ctx } = useEditor();
    const zoom = useTransport(value => value.zoom);
    const busy = useTransport(value => value.busy);
    const duration = timelineDuration(timeline);
    const viewport = useRef<HTMLDivElement>(null);
    const [view, setView] = useState({ left: 0, width: 1200 });
    const trackWidth = Math.max(view.width, 52 + duration * zoom + 180);
    const [scrollable, setScrollable] = useState(trackWidth > view.width + 1);
    useEffect(() => {
        const observer = new ResizeObserver(entries => setView(value => ({ ...value, width: entries[0].contentRect.width })));
        if (viewport.current) observer.observe(viewport.current);
        return () => observer.disconnect();
    }, []);
    useLayoutEffect(() => {
        const element = viewport.current;
        if (!element) return;
        const update = () => setScrollable(element.scrollWidth > element.clientWidth + 1);
        update();
        const frame = requestAnimationFrame(update);
        const observer = new ResizeObserver(update);
        observer.observe(element);
        if (element.firstElementChild) observer.observe(element.firstElementChild);
        return () => { cancelAnimationFrame(frame); observer.disconnect(); };
    }, [trackWidth, timeline.text.length, timeline.audio.length, timeline.visual.length]);
    useEffect(() => {
        const element = viewport.current;
        if (!element) return;
        const wheel = (event: WheelEvent) => {
            if (!(event.ctrlKey || event.metaKey)) return;
            event.preventDefault();
            event.stopPropagation();
            const state = session.getTransport();
            if (state.busy) return;
            const rect = element.getBoundingClientRect();
            const offset = (event.clientX - rect.left) * element.offsetWidth / rect.width;
            const next = zoomTimeline(state.zoom, element.scrollLeft, offset, event.deltaY);
            session.setTransport({ zoom: next.zoom });
            requestAnimationFrame(() => { element.scrollLeft = next.scrollLeft; });
        };
        element.addEventListener("wheel", wheel, { passive: false });
        return () => element.removeEventListener("wheel", wheel);
    }, [session]);
    const step = [1, 2, 5].map(value => value * 10 ** Math.floor(Math.log10(80 / zoom))).find(value => value * zoom >= 60) ?? 10 ** Math.ceil(Math.log10(80 / zoom));
    const ticks: number[] = [];
    for (let time = Math.max(0, Math.floor(view.left / zoom / step) * step); time * zoom < view.left + view.width; time += step) ticks.push(time);
    const visible = (start: number, length: number) => (start + length) * zoom >= view.left - 52 && start * zoom <= view.left + view.width;
    const visuals = visualSegments(timeline);
    return <section className="ve-timeline" style={height ? { height } : undefined} aria-label="时间线编辑区">
        {onResize && <div className="ve-resize-y" role="separator" aria-label="调整时间线编辑区高度" aria-orientation="horizontal" tabIndex={0} onPointerDown={onResize} />}
        <TimelineTools onExport={onExport} onLibrary={onLibrary} />
        <div ref={viewport} className={`ve-scroll${scrollable ? " ve-scroll-x" : ""}`} onScroll={event => setView({ left: event.currentTarget.scrollLeft, width: event.currentTarget.clientWidth })}>
            <div className="ve-track-content" style={{ width: trackWidth }}>
                <div className="ve-ruler" role="slider" aria-label="时间线播放头" aria-valuemin={0} aria-valuemax={duration} tabIndex={0} onPointerDown={event => {
                    const element = event.currentTarget;
                    element.setPointerCapture(event.pointerId);
                    const seek = (clientX: number) => session.setTransport({ time: Math.max(0, Math.min(duration, (clientX - element.getBoundingClientRect().left) / (compact ? ctx.scale : 1) / zoom)), playing: false });
                    seek(event.clientX);
                    element.onpointermove = event => seek(event.clientX);
                    element.onpointerup = element.onpointercancel = () => { element.onpointermove = null; element.onpointerup = null; element.onpointercancel = null; };
                }} onKeyDown={event => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) { event.preventDefault(); const time = session.getTransport().time; session.setTransport({ time: event.key === "Home" ? 0 : event.key === "End" ? duration : Math.max(0, Math.min(duration, time + (event.key === "ArrowRight" ? 1 : -1) / 30)), playing: false }); } }}>
                    {ticks.map(time => <span key={time} className="ve-tick" style={{ left: time * zoom, width: step * zoom }}>{step < 1 ? time.toFixed(2) : formatTime(time)}</span>)}
                </div>
                {textRows(timeline.text).map((row, index) => <div className="ve-track ve-text-track" key={index} role="listbox" aria-label="文本轨道">
                    <div className="ve-track-label"><Type size={15} /></div>
                    {row.filter(clip => visible(clip.start, clip.duration)).map(clip => <ClipView key={clip.id} clip={clip} start={clip.start} zoom={zoom} view={view} text />)}
                </div>)}
                <div className="ve-track ve-visual-track" role="listbox" aria-label="视频轨道">
                    <div className="ve-track-label"><ToolButton disabled={busy} label={timeline.visual.length && timeline.visual.every(clip => clip.muted) ? "开启主轨声音" : "静音主轨"} onClick={() => session.commit({ ...timeline, visual: timeline.visual.map(clip => ({ ...clip, muted: !timeline.visual.every(item => item.muted) })) })}>{timeline.visual.length && timeline.visual.every(clip => clip.muted) ? <VolumeX size={16} /> : <Volume2 size={16} />}</ToolButton></div>
                    {visuals.filter(item => visible(item.start, item.end - item.start)).map(item => <ClipView key={item.clip.id} clip={item.clip} start={item.start} zoom={zoom} view={view} />)}
                    <AddMedia left={52 + (visuals.at(-1)?.end ?? 0) * zoom} />
                </div>
                {timeline.audio.map(clip => <div className="ve-track" key={clip.id} role="listbox" aria-label="音频轨道">
                    <div className="ve-track-label"><ToolButton disabled={busy} label={clip.muted ? "开启音轨声音" : "静音音轨"} onClick={() => session.commit({ ...timeline, audio: timeline.audio.map(item => item.id === clip.id ? { ...item, muted: !item.muted } : item) })}>{clip.muted ? <VolumeX size={16} /> : <Volume2 size={16} />}</ToolButton></div>
                    {visible(clip.start, clipDuration(clip)) && <ClipView clip={clip} start={clip.start} zoom={zoom} view={view} />}
                </div>)}
                <Playhead zoom={zoom} />
            </div>
        </div>
    </section>;
}
