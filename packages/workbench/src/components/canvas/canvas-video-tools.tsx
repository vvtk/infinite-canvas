import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Camera, Maximize, Pause, Play, Volume2, VolumeX, X } from "lucide-react";
import type { CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import { captureDecodedVideoFrame, seekVideoFrame } from "@workbench/lib/canvas/canvas-video-frame";
import { saveVideoToolFiles } from "@workbench/lib/canvas/video-tool-results";
import { readMediaBlob } from "@workbench/services/file-storage";
import { useCanvasVideoToolStore, type CanvasVideoTool } from "@workbench/stores/canvas/use-canvas-video-tool-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import type { ViewportTransform } from "@workbench/types/canvas";
import { formatVideoTime, videoTimelineFrames } from "./video-tool-media";

type Frame = { time: number; blob: Blob; url: string };
type Props = { session: CanvasSession; viewport: ViewportTransform; viewportSize: { width: number; height: number } };

export function CanvasVideoTools({ session, ...view }: Props) {
    const tool = useCanvasVideoToolStore(state => state.tool);
    const snapshot = useSyncExternalStore(session.subscribeView, session.getViewSnapshot);
    const node = snapshot?.nodes.find(item => item.id === tool?.nodeId);
    if (!tool || tool.sessionId !== session.id || tool.controller.signal.aborted || !node) return null;
    return <VideoToolEditor key={`${tool.nodeId}:${tool.mode}`} tool={tool} node={node} session={session} {...view} />;
}

function VideoToolEditor({ session, viewport, viewportSize, tool, node }: Props & { tool: CanvasVideoTool; node: CanvasNodeData }) {
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const video = useRef<HTMLVideoElement>(null);
    const preview = useRef<HTMLDivElement>(null);
    const panel = useRef<HTMLElement>(null);
    const dragging = useRef(false);
    const savedIds = useRef<string[] | null>(null);
    const frameUrls = useRef(new Set<string>());
    const [url, setUrl] = useState("");
    const [reload, setReload] = useState(0);
    const [duration, setDuration] = useState(0);
    const [time, setTime] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [muted, setMuted] = useState(true);
    const [seeking, setSeeking] = useState(false);
    const [ready, setReady] = useState(false);
    const [thumbnails, setThumbnails] = useState<string[]>([]);
    const [frames, setFrames] = useState<Frame[]>([]);
    const [selectedTime, setSelectedTime] = useState<number | null>(null);
    const [phase, setPhase] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [panelHeight, setPanelHeight] = useState(116);
    const signal = tool.controller.signal;
    const busy = phase !== null;
    const locked = busy || savedIds.current !== null;
    const width = Math.min(580, Math.max(0, (viewportSize.width - 24) / viewport.k));
    const count = Math.max(1, Math.ceil((width - 24) / 40));

    function close(focus = false) {
        if (useCanvasVideoToolStore.getState().tool !== tool) return;
        useCanvasVideoToolStore.getState().close();
        if (focus) requestAnimationFrame(() => {
            const button = Array.from(document.querySelectorAll<HTMLButtonElement>("button[data-video-capture-menu]")).find(item => item.dataset.videoCaptureMenu === tool.nodeId);
            button?.focus({ preventScroll: true });
        });
    }

    useEffect(() => {
        const controller = new AbortController();
        const lifetime = AbortSignal.any([signal, session.signal, tool.source.signal, controller.signal]);
        let objectUrl = "";
        setError("");
        setReady(false);
        void readMediaBlob(tool.source.storageKey, tool.source.url, { signal: lifetime }).then(blob => {
            lifetime.throwIfAborted();
            objectUrl = URL.createObjectURL(blob);
            setUrl(objectUrl);
        }).catch(reason => { if (!lifetime.aborted) setError(reason instanceof Error ? reason.message : "无法读取视频"); });
        return () => {
            controller.abort();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [tool, session, signal, reload]);

    useEffect(() => {
        if (!url || !duration) return;
        const controller = new AbortController();
        const lifetime = AbortSignal.any([signal, controller.signal]);
        const urls: string[] = [];
        setThumbnails([]);
        void videoTimelineFrames(url, count, lifetime, blob => {
            urls.push(URL.createObjectURL(blob));
            setThumbnails([...urls]);
        }).catch(reason => { if (!lifetime.aborted) setError(reason instanceof Error ? reason.message : "无法读取视频缩略图"); });
        return () => { controller.abort(); for (const item of urls) URL.revokeObjectURL(item); };
    }, [url, duration, count, signal]);

    useLayoutEffect(() => {
        panel.current?.focus({ preventScroll: true });
        const element = video.current;
        const observer = new ResizeObserver(() => { if (panel.current) setPanelHeight(panel.current.offsetHeight); });
        if (panel.current) observer.observe(panel.current);
        return () => {
            observer.disconnect();
            element?.pause();
            element?.removeAttribute("src");
            element?.load();
        };
    }, []);

    useEffect(() => {
        const outside = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element && !target.closest("[data-canvas-video-tool]") && !document.fullscreenElement?.contains(target)) close();
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || document.fullscreenElement) return;
            event.preventDefault(); event.stopImmediatePropagation(); close(true);
        };
        document.addEventListener("pointerdown", outside, true);
        document.addEventListener("keydown", escape, true);
        return () => {
            document.removeEventListener("pointerdown", outside, true);
            document.removeEventListener("keydown", escape, true);
            for (const item of frameUrls.current) URL.revokeObjectURL(item);
            frameUrls.current.clear();
        };
    }, [tool]);

    function seek(value: number) {
        const element = video.current;
        if (!element || !duration || locked) return;
        element.pause();
        const next = Math.max(0, Math.min(value, Math.max(0, duration - 0.001)));
        if (element.currentTime !== next) element.currentTime = next;
        setTime(next);
    }

    function togglePlay() {
        const element = video.current;
        if (!element || !ready || locked) return;
        if (!element.paused) return element.pause();
        void element.play().catch(() => setError("浏览器无法播放此视频"));
    }

    async function capture() {
        const element = video.current;
        if (!element || !ready || seeking || locked) return;
        element.pause();
        setError("");
        setPhase("截取中");
        try {
            await seekVideoFrame(element, element.currentTime, signal);
            const currentTime = element.currentTime;
            const existing = frames.find(item => item.time.toFixed(6) === currentTime.toFixed(6));
            if (existing) { setSelectedTime(existing.time); return; }
            const blob = await captureDecodedVideoFrame(element, signal);
            signal.throwIfAborted();
            const frameUrl = URL.createObjectURL(blob);
            frameUrls.current.add(frameUrl);
            setFrames(current => [...current, { time: currentTime, blob, url: frameUrl }].sort((a, b) => a.time - b.time));
            setSelectedTime(currentTime);
        } catch (reason) {
            if (!signal.aborted) setError(reason instanceof Error ? reason.message : "截帧失败，请重试");
        } finally { if (!signal.aborted) setPhase(null); }
    }

    async function submit() {
        if (busy || (!frames.length && !savedIds.current)) return;
        video.current?.pause();
        setError("");
        setPhase("保存中");
        try {
            if (savedIds.current) await session.flush();
            else await saveVideoToolFiles(session, node.id, tool.source, frames.map(frame => new File([frame.blob], `${node.title || "视频"} ${frame.time.toFixed(3)}秒.png`, { type: "image/png" })), signal, ids => { savedIds.current = ids; });
            signal.throwIfAborted();
            const ids = savedIds.current!;
            close();
            session.setSelection({ nodeIds: ids, connectionId: null }, { kind: "ui" });
        } catch (reason) {
            if (!signal.aborted) setError(savedIds.current ? "结果已加入画布，但保存失败。请重试保存。" : reason instanceof Error ? reason.message : "保存失败，请重试");
        } finally { if (!signal.aborted) setPhase(null); }
    }

    const nodeLeft = viewport.x + node.position.x * viewport.k;
    const nodeTop = viewport.y + node.position.y * viewport.k;
    const left = Math.max(12, Math.min(nodeLeft + (node.width - width) * viewport.k / 2, viewportSize.width - width * viewport.k - 12));
    const top = Math.max(12, Math.min(nodeTop + node.height * viewport.k + 20 * viewport.k, viewportSize.height - panelHeight * viewport.k - 12));
    const buttonClass = "inline-flex h-9 items-center justify-center gap-2 rounded-lg px-3 text-sm hover:bg-black/5 disabled:pointer-events-none disabled:opacity-40 dark:hover:bg-white/10";

    return <>
        <div ref={preview} className="absolute z-[72] overflow-hidden rounded-[18px]" data-canvas-video-tool data-canvas-no-zoom style={{ left: nodeLeft, top: nodeTop, width: node.width * viewport.k, height: node.height * viewport.k, background: theme.toolbar.panel, color: theme.node.text }} onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
            <video ref={video} src={url || undefined} playsInline muted={muted} preload="auto" className="size-full object-contain" onLoadedMetadata={event => {
                const value = event.currentTarget.duration;
                if (!Number.isFinite(value) || value <= 0) { setError("无法读取视频时长"); return; }
                setDuration(value);
            }} onLoadedData={() => setReady(true)} onSeeking={() => setSeeking(true)} onSeeked={() => { setSeeking(false); setReady(true); }} onTimeUpdate={event => setTime(event.currentTarget.currentTime)} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} onError={() => { if (url) { setReady(false); setError("无法解码视频，请重试或更换素材"); } }} />
            {!ready && <span role="status" className="absolute inset-0 grid place-items-center text-sm">{error ? "预览不可用" : "加载视频…"}</span>}
            <div className="absolute bottom-3 right-3 flex gap-2">
                <button type="button" className="grid size-9 place-items-center rounded-full backdrop-blur" style={{ background: theme.toolbar.panel }} aria-label={muted ? "取消静音" : "静音"} onClick={() => setMuted(value => !value)}>{muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}</button>
                <button type="button" className="grid size-9 place-items-center rounded-full backdrop-blur" style={{ background: theme.toolbar.panel }} aria-label="全屏预览" onClick={() => {
                    const action = document.fullscreenElement ? document.exitFullscreen() : preview.current?.requestFullscreen();
                    void action?.catch(() => setError("浏览器无法进入全屏预览"));
                }}><Maximize className="size-4" /></button>
            </div>
        </div>
        <section ref={panel} tabIndex={-1} role="region" aria-label="自定义视频截帧" data-canvas-video-tool data-canvas-no-zoom data-canvas-shortcuts-ignore className="absolute z-[75] rounded-2xl p-3 outline-none backdrop-blur-xl" style={{ left, top, width, transform: `scale(${viewport.k})`, transformOrigin: "top left", background: theme.toolbar.panel, color: theme.node.text }} onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
            <div className="relative h-11 touch-none select-none" role="slider" aria-label="定位视频时间" aria-valuemin={0} aria-valuemax={duration} aria-valuenow={time} aria-valuetext={formatVideoTime(time)} aria-disabled={!ready || locked} tabIndex={ready && !locked ? 0 : -1}
                onPointerDown={event => {
                    if (event.button !== 0 || !ready || locked) return;
                    event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); dragging.current = true;
                    const rect = event.currentTarget.getBoundingClientRect(); seek((event.clientX - rect.left) / rect.width * duration);
                }} onPointerMove={event => {
                    if (!dragging.current) return;
                    const rect = event.currentTarget.getBoundingClientRect(); seek((event.clientX - rect.left) / rect.width * duration);
                }} onPointerUp={() => { dragging.current = false; }} onPointerCancel={() => { dragging.current = false; }} onLostPointerCapture={() => { dragging.current = false; }}
                onKeyDown={event => {
                    if (!["ArrowLeft", "ArrowRight", "Home", "End", " "].includes(event.key)) return;
                    event.preventDefault(); event.stopPropagation();
                    if (event.key === " ") togglePlay();
                    else seek(event.key === "Home" ? 0 : event.key === "End" ? duration : time + (event.key === "ArrowLeft" ? -0.1 : 0.1));
                }}>
                <div className="flex h-full overflow-hidden rounded-md" style={{ background: theme.node.fill }}>{Array.from({ length: count }, (_, index) => <div key={index} className="h-full min-w-0 flex-1">{thumbnails[index] && <img src={thumbnails[index]} alt="" draggable={false} className="size-full object-cover" />}</div>)}</div>
                <div className="pointer-events-none absolute inset-y-[-3px] w-0.5" style={{ left: `${duration ? time / duration * 100 : 0}%`, background: theme.node.activeStroke }} />
            </div>
            <div className="mt-2.5 flex items-center justify-between gap-2">
                <button type="button" className={`${buttonClass} shrink-0 px-1 text-xs tabular-nums`} disabled={!ready || locked} aria-label={playing ? "暂停" : "播放"} onClick={togglePlay}>{playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}<span>{formatVideoTime(time)} / {formatVideoTime(duration)}</span></button>
                <button type="button" className={buttonClass} disabled={!ready || seeking || locked} onClick={() => { void capture(); }}><Camera className="size-4" />截取帧</button>
                <button type="button" className={`${buttonClass} min-w-24 font-medium disabled:opacity-30`} style={{ background: theme.node.text, color: theme.toolbar.panel }} disabled={busy || (!frames.length && !savedIds.current)} title={!frames.length ? "请至少截取 1 帧" : undefined} onClick={() => { void submit(); }}>{phase || (savedIds.current ? "重试保存" : "确认")}</button>
            </div>
            {frames.length > 0 && <div className="mt-3 flex gap-2 overflow-x-auto pb-1" aria-label="已截取帧">
                {frames.map(frame => <div key={frame.time} className="relative shrink-0">
                    <button type="button" disabled={locked} className="block w-16 rounded-md p-0.5 text-center text-[10px] tabular-nums" style={{ outline: selectedTime === frame.time ? `1px solid ${theme.node.activeStroke}` : undefined }} aria-label={`预览 ${frame.time.toFixed(3)} 秒的帧`} onClick={() => { seek(frame.time); setSelectedTime(frame.time); }}><img src={frame.url} alt="" className="h-11 w-full rounded object-cover" /><span>{frame.time.toFixed(2)}s</span></button>
                    <button type="button" disabled={locked} className="absolute right-0 top-0 grid size-5 place-items-center rounded-full" style={{ background: theme.toolbar.panel }} aria-label={`移除 ${frame.time.toFixed(3)} 秒的帧`} onClick={() => {
                        setFrames(current => current.filter(item => item !== frame));
                        if (selectedTime === frame.time) setSelectedTime(null);
                        URL.revokeObjectURL(frame.url); frameUrls.current.delete(frame.url);
                    }}><X className="size-3" /></button>
                </div>)}
            </div>}
            {error && <div role="alert" className="mt-2 flex items-center justify-between gap-2 text-xs"><span>{error}</span>{!ready && <button type="button" className={buttonClass} onClick={() => setReload(value => value + 1)}>重试</button>}</div>}
        </section>
    </>;
}
