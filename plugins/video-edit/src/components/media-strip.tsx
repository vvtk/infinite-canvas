import { useEffect, useRef, useState } from "react";
import type { MediaClip, TimelineAsset } from "@infinite-canvas/video-runtime/timeline";
import { useAssetUrl, useEditor } from "./editor-context";

function mediaEvent(element: HTMLMediaElement, name: string, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        const clear = () => { element.removeEventListener(name, done); element.removeEventListener("error", fail); signal.removeEventListener("abort", abort); };
        const done = () => { clear(); resolve(); };
        const fail = () => { clear(); reject(new Error("无法读取媒体缩略图")); };
        const abort = () => { clear(); reject(signal.reason); };
        signal.throwIfAborted();
        element.addEventListener(name, done, { once: true });
        element.addEventListener("error", fail, { once: true });
        signal.addEventListener("abort", abort, { once: true });
    });
}

export function MediaStrip({ asset, clip, zoom, visibleLeft, visibleWidth }: { asset: TimelineAsset; clip: MediaClip; zoom: number; visibleLeft: number; visibleWidth: number }) {
    const editor = useEditor();
    const url = useAssetUrl(asset);
    const [frames, setFrames] = useState<{ left: number; url: string }[]>([]);
    const [wave, setWave] = useState<Float32Array | null>(null);
    const cache = useRef(new Map<number, string>());
    const first = Math.floor(Math.max(0, visibleLeft) / 72);
    const last = Math.ceil((Math.max(0, visibleLeft) + visibleWidth) / 72);
    const count = Math.ceil((clip.out - clip.in) * zoom / 72);
    useEffect(() => () => { for (const value of cache.current.values()) URL.revokeObjectURL(value); cache.current.clear(); }, [url]);
    useEffect(() => {
        if (!url || asset.kind !== "video") return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, editor.ctx.scope.signal]);
        const video = document.createElement("video");
        video.muted = true;
        video.preload = "auto";
        const canvas = document.createElement("canvas");
        canvas.width = 144;
        canvas.height = 116;
        const desired = Array.from({ length: Math.max(0, Math.min(count, last) - first) }, (_, index) => ({ left: (index + first) * 72, time: Math.min(clip.out - 1 / 30, clip.in + (index + first) * 72 / zoom) }));
        const keep = new Set(desired.map(item => item.time));
        for (const [time, value] of cache.current) if (!keep.has(time)) { URL.revokeObjectURL(value); cache.current.delete(time); }
        const publish = () => setFrames(desired.flatMap(item => cache.current.has(item.time) ? [{ left: item.left, url: cache.current.get(item.time)! }] : []));
        publish();
        void (async () => {
            const loaded = mediaEvent(video, "loadeddata", signal);
            video.src = url;
            await loaded;
            for (const item of desired) {
                signal.throwIfAborted();
                if (cache.current.has(item.time)) continue;
                if (Math.abs(video.currentTime - item.time) > 0.001) {
                    const seeked = mediaEvent(video, "seeked", signal);
                    video.currentTime = Math.max(0, item.time);
                    await seeked;
                }
                const ratio = canvas.width / canvas.height;
                const sourceWidth = Math.min(video.videoWidth, video.videoHeight * ratio);
                const sourceHeight = sourceWidth / ratio;
                canvas.getContext("2d")!.drawImage(video, (video.videoWidth - sourceWidth) / 2, (video.videoHeight - sourceHeight) / 2, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
                const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg"));
                signal.throwIfAborted();
                if (blob) cache.current.set(item.time, URL.createObjectURL(blob));
                publish();
            }
        })().catch(reason => { if (!signal.aborted) editor.report(reason); });
        return () => { controller.abort(); video.pause(); video.removeAttribute("src"); video.load(); };
    }, [url, asset.kind, first, last, count, clip.in, clip.out, zoom]);
    useEffect(() => {
        if (asset.kind !== "audio") return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, editor.ctx.scope.signal]);
        const audio = new AudioContext();
        void editor.read(asset, signal).then(file => file.arrayBuffer()).then(data => audio.decodeAudioData(data)).then(buffer => {
            signal.throwIfAborted();
            const samples = buffer.getChannelData(0);
            setWave(samples.slice());
        }).catch(reason => { if (!signal.aborted) editor.report(reason); }).finally(() => { void audio.close(); });
        return () => { controller.abort(); setWave(null); };
    }, [asset.slot, asset.kind]);
    if (asset.kind === "image") return <div className="ve-strip" style={{ backgroundImage: url ? `url(${JSON.stringify(url)})` : undefined, backgroundRepeat: "repeat-x", backgroundSize: "auto 100%" }} />;
    if (asset.kind === "video") return <div className="ve-strip">{frames.map(frame => <img alt="" key={frame.left} src={frame.url} style={{ position: "absolute", left: frame.left, width: 72 }} />)}</div>;
    if (!wave) return null;
    const left = Math.max(0, visibleLeft);
    const width = Math.min(visibleWidth, (clip.out - clip.in) * zoom - left);
    const bars: string[] = [];
    for (let x = 0; x < width; x += 3) {
        const from = Math.floor((clip.in + (left + x) / zoom) / asset.duration * wave.length);
        const to = Math.min(wave.length, Math.ceil((clip.in + (left + x + 3) / zoom) / asset.duration * wave.length));
        let peak = 0;
        for (let i = from; i < to; i++) peak = Math.max(peak, Math.abs(wave[i]));
        bars.push(`M${x} ${29 - peak * 24}V${29 + peak * 24}`);
    }
    return <svg className="ve-strip" style={{ left, width }} viewBox={`0 0 ${width} 58`} preserveAspectRatio="none" aria-hidden><path d={bars.join("")} stroke="currentColor" opacity="0.55" strokeWidth={1.5} /></svg>;
}
