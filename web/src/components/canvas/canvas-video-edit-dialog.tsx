import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Alert, Button, InputNumber, Modal, Select, Slider, Spin } from "antd";
import { ArrowDown, ArrowUp, Pause, Play, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { getMediaBlob } from "@/services/file-storage";
import { CanvasNodeType, type CanvasNodeData, type CanvasVideoEditRecipe } from "@/types/canvas";

export function isCanvasVideoSource(node: CanvasNodeData) {
    return node.type === CanvasNodeType.Video && Boolean(node.metadata?.content);
}

type Phase = "loading" | "encoding" | "saving";

async function readVideo(node: CanvasNodeData, signal: AbortSignal) {
    const { storageKey, content } = node.metadata ?? {};
    const local = storageKey ? await getMediaBlob(storageKey) : null;
    signal.throwIfAborted();
    if (local?.size) return local;
    if (!content) throw new Error("Video source is missing");
    const response = await fetch(content, { signal });
    if (!response.ok) throw new Error("Unable to read the video source");
    const blob = await response.blob();
    if (!blob.size) throw new Error("The video source is empty");
    return blob;
}

export function CanvasVideoEditDialog({ edit, nodes, upstreamOnly = false, onClose, onSave }: {
    edit: CanvasVideoEditRecipe;
    nodes: readonly CanvasNodeData[];
    upstreamOnly?: boolean;
    onClose: () => void;
    onSave: (file: File, sources: CanvasNodeData[], signal: AbortSignal, recipe: CanvasVideoEditRecipe) => Promise<void>;
}) {
    const { t } = useTranslation();
    const [ids, setIds] = useState(edit.ids);
    const [phase, setPhase] = useState<Phase | null>(null);
    const [failed, setFailed] = useState(false);
    const [playing, setPlaying] = useState(false);
    const [previewFailed, setPreviewFailed] = useState(false);
    const [duration, setDuration] = useState(0);
    const [start, setStart] = useState<number | null>(0);
    const [end, setEnd] = useState<number | null>(null);
    const savedRange = useRef(edit.range);
    const player = useRef<HTMLVideoElement>(null);
    const job = useRef<AbortController | null>(null);
    const source = nodes.find((node) => node.id === ids[0]);
    const trim = edit.kind === "trim";
    const label = (node?: CanvasNodeData) => node?.title || t("assets.kinds.video");
    const rangeValid = start !== null && end !== null && start >= 0 && end > start && end <= duration;
    const available = nodes.filter((node) => !ids.includes(node.id));
    const sources = ids.map((id) => nodes.find((node) => node.id === id));
    const ready = trim ? rangeValid && Boolean(source) && !previewFailed : ids.length >= 2 && sources.every(Boolean);

    useLayoutEffect(() => () => job.current?.abort(), []);
    useEffect(() => {
        if (!playing || start === null || end === null) return;
        let frame = 0;
        const loop = () => {
            const video = player.current;
            if (!video || video.paused) return;
            if (video.currentTime >= end || video.currentTime < start) video.currentTime = start;
            frame = requestAnimationFrame(loop);
        };
        frame = requestAnimationFrame(loop);
        return () => cancelAnimationFrame(frame);
    }, [playing, start, end]);

    function seek(time: number) {
        const video = player.current;
        if (!video?.duration || !Number.isFinite(time)) return;
        video.pause();
        video.currentTime = Math.min(video.duration, Math.max(0, time));
    }

    function chooseTrimSource(id: string) {
        if (id === ids[0] && source) return;
        savedRange.current = undefined;
        setIds([id]);
        setPlaying(false);
        setPreviewFailed(false);
        setDuration(0);
        setStart(0);
        setEnd(null);
    }

    function move(index: number, offset: number) {
        const next = [...ids];
        const target = index + offset;
        [next[index], next[target]] = [next[target], next[index]];
        setIds(next);
    }

    function close() {
        job.current?.abort();
        onClose();
    }

    async function submit() {
        if (!ready || job.current) return;
        const controller = new AbortController();
        job.current = controller;
        const { signal } = controller;
        const selected = sources.filter((node): node is CanvasNodeData => Boolean(node));
        setFailed(false);
        setPhase("loading");
        player.current?.pause();
        try {
            const { editCanvasVideo } = await import("@/lib/canvas/canvas-video-edit");
            const blobs: Blob[] = [];
            for (const node of selected) blobs.push(await readVideo(node, signal));
            const operation = trim && rangeValid
                ? { kind: "trim" as const, source: blobs[0], start, end }
                : { kind: "merge" as const, sources: blobs };
            const blob = await editCanvasVideo(operation, signal, setPhase);
            signal.throwIfAborted();
            setPhase("saving");
            const title = trim ? t("canvas.videoEdit.trimmedTitle", { name: label(source).replace(/\.[a-z0-9]+$/i, "") }) : t("canvas.videoEdit.mergedTitle");
            const recipe: CanvasVideoEditRecipe = { kind: edit.kind, ids: selected.map((node) => node.id) };
            if (operation.kind === "trim") recipe.range = { start: operation.start, end: operation.end };
            await onSave(new File([blob], `${title}.mp4`, { type: "video/mp4" }), selected, signal, recipe);
            if (!signal.aborted) onClose();
        } catch {
            if (!signal.aborted) setFailed(true);
        } finally {
            if (job.current === controller) job.current = null;
            if (!signal.aborted) setPhase(null);
        }
    }

    return (
        <Modal
            open
            title={t(trim ? "canvas.videoEdit.trim" : "canvas.videoEdit.merge")}
            width={600}
            onCancel={close}
            onOk={() => void submit()}
            okText={t("canvas.videoEdit.create")}
            cancelText={t("common.cancel")}
            okButtonProps={{ disabled: !ready || Boolean(phase) }}
            mask={{ closable: false }}
        >
            <div className="space-y-4 py-2" data-canvas-shortcuts-ignore>
                {upstreamOnly && nodes.length === 0 ? <Alert showIcon type="info" title={t("canvas.videoEdit.connectSource")} /> : null}
                {trim ? (
                    <>
                        {upstreamOnly ? (
                            <Select<string>
                                aria-label={t("canvas.videoEdit.chooseSource")}
                                className="w-full"
                                value={source?.id ?? null}
                                placeholder={t("canvas.videoEdit.chooseSource")}
                                options={nodes.map((node) => ({ value: node.id, label: label(node) }))}
                                disabled={Boolean(phase)}
                                onChange={chooseTrimSource}
                            />
                        ) : null}
                        {source ? (
                            <video
                                key={source.id}
                                className="h-56 w-full rounded-lg bg-black object-contain sm:h-64"
                                src={source.metadata?.content}
                                preload="metadata"
                                playsInline
                                onLoadedMetadata={(event) => {
                                    const seconds = event.currentTarget.duration;
                                    if (!Number.isFinite(seconds) || seconds <= 0) {
                                        setPreviewFailed(true);
                                        return;
                                    }
                                    const limit = Math.round(seconds * 1000) / 1000 || seconds;
                                    setPreviewFailed(false);
                                    const range = savedRange.current;
                                    setStart(range?.start ?? 0);
                                    setDuration(limit);
                                    setEnd(range?.end ?? limit);
                                }}
                                onError={() => setPreviewFailed(true)}
                                onPlay={() => setPlaying(true)}
                                onPause={() => setPlaying(false)}
                                onEnded={() => {
                                    const video = player.current;
                                    if (!video || !rangeValid) return;
                                    video.currentTime = start;
                                    void video.play().catch(() => setPlaying(false));
                                }}
                                ref={player}
                            />
                        ) : null}
                        {previewFailed || (!source && !upstreamOnly) ? <Alert type="error" showIcon title={t("canvas.videoEdit.previewFailed")} /> : null}
                        {upstreamOnly && !source && ids.length > 0 ? <Alert type="warning" showIcon title={t("canvas.videoEdit.missing")} /> : null}
                        <Slider
                            range
                            min={0}
                            max={duration || 1}
                            step={0.001}
                            value={[start ?? 0, end ?? duration]}
                            ariaLabelForHandle={[t("canvas.videoEdit.start"), t("canvas.videoEdit.end")]}
                            tooltip={{ formatter: (value) => value?.toFixed(3) }}
                            disabled={!duration || Boolean(phase)}
                            onChange={([a, b]) => {
                                seek(a !== start ? a : b);
                                setStart(a);
                                setEnd(b);
                            }}
                        />
                        <div className="flex flex-wrap items-end gap-3">
                            <label className="grid gap-1">
                                <span>{t("canvas.videoEdit.start")}</span>
                                <InputNumber value={start} min={0} max={duration} step={0.001} disabled={!duration || Boolean(phase)} onChange={(value) => { setStart(value); if (value !== null) seek(value); }} />
                            </label>
                            <label className="grid gap-1">
                                <span>{t("canvas.videoEdit.end")}</span>
                                <InputNumber value={end} min={0} max={duration} step={0.001} disabled={!duration || Boolean(phase)} onChange={(value) => { setEnd(value); if (value !== null) seek(value); }} />
                            </label>
                            <Button icon={playing ? <Pause size={15} /> : <Play size={15} />} disabled={!ready || Boolean(phase)} onClick={() => {
                                const video = player.current;
                                if (!video || start === null) return;
                                if (!video.paused) return video.pause();
                                video.currentTime = start;
                                void video.play().catch(() => setPlaying(false));
                            }}>{t(playing ? "canvas.videoEdit.pause" : "canvas.videoEdit.preview")}</Button>
                        </div>
                        {duration > 0 ? (
                            <div className="text-sm" role="status">
                                {rangeValid ? t("canvas.videoEdit.duration", { seconds: (end - start).toFixed(3) }) : t("canvas.videoEdit.invalidRange")}
                            </div>
                        ) : null}
                    </>
                ) : (
                    <>
                        <ol className="max-h-72 space-y-2 overflow-y-auto">
                            {sources.map((node, index) => (
                                <li key={ids[index]} className="flex items-center gap-2 rounded-lg border border-current/15 px-3 py-2">
                                    <span className="shrink-0 tabular-nums opacity-65">{index + 1}.</span>
                                    <span className="min-w-0 flex-1 truncate" title={label(node)}>{node ? label(node) : t("canvas.videoEdit.missing")}</span>
                                    <Button type="text" size="small" aria-label={t("canvas.videoEdit.up")} icon={<ArrowUp size={15} />} disabled={index === 0 || Boolean(phase)} onClick={() => move(index, -1)} />
                                    <Button type="text" size="small" aria-label={t("canvas.videoEdit.down")} icon={<ArrowDown size={15} />} disabled={index === ids.length - 1 || Boolean(phase)} onClick={() => move(index, 1)} />
                                    <Button type="text" size="small" aria-label={t("canvas.videoEdit.remove")} icon={<X size={15} />} disabled={Boolean(phase)} onClick={() => setIds((items) => items.filter((id) => id !== ids[index]))} />
                                </li>
                            ))}
                        </ol>
                        <Select<string>
                            showSearch={{ optionFilterProp: "label" }}
                            className="w-full"
                            value={null}
                            placeholder={t(upstreamOnly ? "canvas.videoEdit.addUpstream" : "canvas.videoEdit.add")}
                            aria-label={t(upstreamOnly ? "canvas.videoEdit.addUpstream" : "canvas.videoEdit.add")}
                            disabled={!available.length || Boolean(phase)}
                            options={available.map((node) => ({ value: node.id, label: label(node) }))}
                            onChange={(id) => setIds((items) => [...items, id])}
                        />
                        <div className="text-sm opacity-70">{t(ids.length < 2 ? "canvas.videoEdit.needTwo" : "canvas.videoEdit.order")}</div>
                    </>
                )}
                {phase ? <div className="flex items-center gap-2" role="status"><Spin size="small" />{t(`canvas.videoEdit.${phase}`)}</div> : null}
                {failed ? <Alert type="error" showIcon title={t("canvas.videoEdit.failed")} /> : null}
            </div>
        </Modal>
    );
}
