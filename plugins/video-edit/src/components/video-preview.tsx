import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Ratio, Maximize, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { aspectRatios, clipDuration, formatTime, outputSize, timelineDuration, visualSegments, type AudioClip } from "@infinite-canvas/video-runtime/timeline";
import { PreviewText } from "./preview-text";
import { togglePlayback, useAssetUrl, useEditor, useTransport } from "./editor-context";
import { ToolButton } from "./tool-button";

function AudioPreview({ clip }: { clip: AudioClip }) {
    const { timeline, session, ctx, report } = useEditor();
    const asset = timeline.assets.find(item => item.id === clip.assetId);
    const url = useAssetUrl(asset);
    const ref = useRef<HTMLAudioElement>(null);
    useEffect(() => {
        const sync = () => {
            const audio = ref.current;
            if (!audio || !url) return;
            const state = session.getTransport();
            const active = state.time >= clip.start && state.time < clip.start + clipDuration(clip);
            audio.volume = Math.min(1, clip.volume * state.volume);
            audio.muted = clip.muted || state.muted;
            if (!active || !state.playing || state.owner !== (ctx.scope.viewId ?? "editor")) { audio.pause(); return; }
            const desired = clip.in + state.time - clip.start;
            if (Math.abs(audio.currentTime - desired) > 1 / 30) audio.currentTime = desired;
            if (audio.paused) void audio.play().catch(report);
        };
        const unsubscribe = session.subscribeTransport(sync);
        sync();
        return () => { unsubscribe(); ref.current?.pause(); };
    }, [url, clip, session, ctx.scope.viewId]);
    return <audio ref={ref} src={url || undefined} preload="auto" onCanPlay={() => session.setTransport({})} />;
}

export function VideoPreview() {
    const editor = useEditor();
    const { timeline, session, ctx, compact, report } = editor;
    const transport = useTransport();
    const duration = timelineDuration(timeline);
    const displayTime = duration && transport.time >= duration ? Math.max(0, duration - 1 / 30) : transport.time;
    const segment = visualSegments(timeline).find(item => displayTime >= item.start && displayTime < item.end);
    const asset = timeline.assets.find(item => item.id === segment?.clip.assetId);
    const url = useAssetUrl(asset);
    const size = outputSize(timeline);
    const activeText = timeline.text.filter(clip => displayTime >= clip.start && displayTime < clip.start + clip.duration);
    const stage = useRef<HTMLDivElement>(null);
    const video = useRef<HTMLVideoElement>(null);
    const ready = useRef(false);
    const [bounds, setBounds] = useState({ width: 0, height: 0 });
    useEffect(() => {
        const observer = new ResizeObserver(entries => { const box = entries[0].contentRect; setBounds({ width: box.width, height: box.height }); });
        if (stage.current) observer.observe(stage.current);
        return () => observer.disconnect();
    }, [compact]);
    const ratio = size.width / size.height;
    const width = Math.max(0, Math.min(bounds.width, bounds.height * ratio));

    useLayoutEffect(() => { ready.current = !asset; }, [url, asset?.id]);
    useEffect(() => {
        if (!transport.playing || transport.owner !== (ctx.scope.viewId ?? "editor")) return;
        let raf = 0;
        let previous = performance.now();
        const tick = (now: number) => {
            const state = session.getTransport();
            const delta = (now - previous) / 1000;
            previous = now;
            if (ready.current) {
                const time = Math.min(duration, state.time + delta);
                session.setTransport({ time, playing: time < duration });
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => { cancelAnimationFrame(raf); video.current?.pause(); };
    }, [transport.playing, transport.owner, duration, session, ctx.scope.viewId]);

    useEffect(() => {
        const player = video.current;
        if (!player || !segment || !url) return;
        const desired = segment.clip.in + displayTime - segment.start;
        player.volume = Math.min(1, segment.clip.volume * transport.volume);
        player.muted = segment.clip.muted || transport.muted;
        if (Math.abs(player.currentTime - desired) > 1 / 30) player.currentTime = desired;
        if (transport.playing && transport.owner === (ctx.scope.viewId ?? "editor") && ready.current) {
            if (player.paused) void player.play().catch(reason => { session.setTransport({ playing: false }); report(reason); });
        } else player.pause();
    }, [transport, segment?.clip.id, url]);

    return <section className="ve-preview" aria-label="时间线预览">
        <div ref={stage} className="ve-preview-stage" onPointerDown={() => session.setTransport({ selected: null })}>
            <div className="ve-preview-frame" style={{ width, height: width / ratio }}>
                {url && asset?.kind === "video" ? <video key={url} ref={video} src={url} playsInline preload="auto" onLoadedMetadata={event => { if (segment) event.currentTarget.currentTime = segment.clip.in + displayTime - segment.start; }} onCanPlay={() => { ready.current = true; session.setTransport({}); }} onWaiting={() => { ready.current = false; }} onError={() => { session.setTransport({ playing: false }); report(new Error("浏览器无法预览此视频")); }} /> : url && asset?.kind === "image" ? <img draggable={false} src={url} alt={asset.name} onLoad={() => { ready.current = true; }} onError={() => { session.setTransport({ playing: false }); report(new Error("无法预览此图片")); }} /> : null}
                {width > 0 && activeText.map(clip => <PreviewText key={clip.id} clip={clip} {...size} scale={width / size.width} stageWidth={bounds.width} />)}
                {!timeline.assets.length && !timeline.text.length && <div className="ve-kind ve-empty" style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", color: ctx.theme.node.muted }}>添加素材开始剪辑</div>}
            </div>
        </div>
        {compact ? <label className="ve-aspect">
            <Ratio size={19} />{timeline.aspectRatio === "auto" ? "纵横比" : timeline.aspectRatio}
            <select aria-label="画面比例" disabled={transport.busy} value={timeline.aspectRatio} onChange={event => session.commit({ ...timeline, aspectRatio: event.target.value })}>
                {aspectRatios.map(ratio => <option key={ratio} value={ratio}>{ratio === "auto" ? "自动" : ratio}</option>)}
            </select>
        </label> : <div className="ve-preview-controls">
            <ToolButton label={transport.playing ? "暂停时间线预览" : "播放时间线预览"} disabled={!duration || transport.busy} onClick={() => togglePlayback(editor)}>{transport.playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}</ToolButton>
            <span>{formatTime(transport.time, true)} <span className="ve-muted">/ {formatTime(duration, true)}</span></span>
            <div className="ve-preview-options">
                <select aria-label="画面比例" disabled={transport.busy} value={timeline.aspectRatio} onChange={event => session.commit({ ...timeline, aspectRatio: event.target.value })} style={{ border: 0, background: "transparent", width: 65, padding: 0 }}>{aspectRatios.map(ratio => <option key={ratio} value={ratio}>{ratio === "auto" ? "自动" : ratio}</option>)}</select>
                <ToolButton label={transport.muted ? "取消预览静音" : "预览静音"} aria-pressed={transport.muted} onClick={() => session.setTransport({ muted: !transport.muted })}>{transport.muted ? <VolumeX size={15} /> : <Volume2 size={15} />}</ToolButton>
                <input type="range" aria-label="预览音量" min={0} max={1} step={0.01} value={transport.volume} onChange={event => session.setTransport({ volume: Number(event.target.value) })} style={{ width: 48 }} />
                <ToolButton label="全屏播放" onClick={() => { if (document.fullscreenElement) void document.exitFullscreen().catch(report); else void stage.current?.requestFullscreen().catch(report); }}><Maximize size={15} /></ToolButton>
            </div>
        </div>}
        {timeline.audio.map(clip => <AudioPreview key={clip.id} clip={clip} />)}
    </section>;
}

export function CanvasPreview() {
    const { ctx } = useEditor();
    const owner = useTransport(value => value.owner);
    return owner && owner !== (ctx.scope.viewId ?? "editor") ? null : <VideoPreview />;
}
