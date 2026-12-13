import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { timelineDuration, visualSegments, type TimelineAsset } from "@infinite-canvas/video-runtime/timeline";
import { useTimeline } from "../lib/use-timeline";
import { appendAsset, ignoreEditShortcut, moveClip, removeClip, splitClip } from "../lib/timeline";
import { inspectMedia, readCanvasAsset, type CanvasAsset } from "../lib/media";
import "./editor.css";
import type { Transport } from "../lib/session";

type EditorState = ReturnType<typeof useTimeline> & {
    ctx: CanvasNodeContext;
    compact: boolean;
    style: CSSProperties;
    error: string;
    report(reason: unknown): void;
    clearError(): void;
    importing: boolean;
    openFiles(): void;
    addSource(source: CanvasAsset): Promise<void>;
    append(asset: TimelineAsset): void;
};
const EditorContext = createContext<EditorState | null>(null);

export function EditorProvider({ ctx, compact = false, children }: { ctx: CanvasNodeContext; compact?: boolean; children: ReactNode }) {
    const entry = useTimeline(ctx);
    const [importing, setImporting] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    const [error, setError] = useState("");
    const report = (reason: unknown) => { if (!ctx.scope.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); };
    const append = (asset: TimelineAsset) => {
        if (entry.session.getTransport().busy) return;
        entry.session.commit(appendAsset(entry.session.getSnapshot().timeline, asset, entry.session.getTransport().time));
    };
    async function addFile(file: File) {
        if (entry.session.getTransport().busy) return;
        const asset = await inspectMedia(file, file.name, ctx.scope.signal);
        entry.session.files.set(asset.slot, file);
        append(asset);
        await entry.session.flush();
    }
    async function addSource(source: CanvasAsset) {
        if (entry.session.getTransport().busy) return;
        const existing = entry.session.getSnapshot().timeline.assets.find(asset => asset.sourceId === source.id);
        if (existing) { append(existing); return; }
        const { asset, file } = await readCanvasAsset(ctx, source, ctx.scope.signal);
        ctx.scope.signal.throwIfAborted();
        const current = entry.session.getSnapshot().timeline.assets.find(item => item.sourceId === source.id);
        if (!current) entry.session.files.set(asset.slot, file);
        append(current ?? asset);
        await entry.session.flush();
    }
    useEffect(() => {
        if (!compact) entry.session.setTransport({ playing: false, owner: ctx.scope.viewId ?? "editor" });
        return () => { if (entry.session.getTransport().owner === (ctx.scope.viewId ?? "editor")) entry.session.setTransport({ playing: false, owner: "" }); };
    }, [entry.session, compact, ctx.scope.viewId]);
    const theme = ctx.theme;
    const style = {
        "--ve-bg": theme.canvas.background, "--ve-panel": theme.node.panel, "--ve-surface": theme.toolbar.panel,
        "--ve-text": theme.node.text, "--ve-muted": theme.node.muted, "--ve-line": theme.node.stroke,
        "--ve-hover": theme.toolbar.itemHover, "--ve-accent": theme.node.activeStroke,
    } as CSSProperties;
    return <EditorContext.Provider value={{ ...entry, ctx, compact, style, error: error || entry.error, report, clearError: () => { setError(""); if (!entry.dirty) entry.session.reportError(""); }, importing, openFiles: () => input.current?.click(), addSource, append }}>
        <div className={`ve-editor ${compact ? "ve-compact" : "ve-full"}`} style={style} data-canvas-shortcuts-ignore data-canvas-no-zoom
            onPointerDown={event => { if (!compact || (event.target as HTMLElement).closest("button,input,select,textarea,[role=slider],.ve-scroll,[role=separator],.ve-text-box,.ve-text-tools")) event.stopPropagation(); }}
            onMouseDown={event => { if (!compact || (event.target as HTMLElement).closest("button,input,select,textarea,[role=slider],.ve-scroll,[role=separator],.ve-text-box,.ve-text-tools")) event.stopPropagation(); }}
            onDoubleClick={event => { event.stopPropagation(); if (compact && !(event.target as HTMLElement).closest("button,input,select,textarea")) ctx.openPanel(); }} onWheel={event => event.stopPropagation()}
            onKeyDown={event => {
                if (event.defaultPrevented || ignoreEditShortcut(event.target as HTMLElement, event.nativeEvent.isComposing)) return;
                const state = entry.session.getTransport();
                if (state.busy) return;
                const timeline = entry.session.getSnapshot().timeline;
                if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void entry.session.flush().catch(report); }
                else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") { event.preventDefault(); if (event.shiftKey) entry.session.redo(); else entry.session.undo(); }
                else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") { event.preventDefault(); entry.session.redo(); }
                else if (event.key === " ") { event.preventDefault(); togglePlayback({ session: entry.session, ctx }); }
                else if ((event.key === "Delete" || event.key === "Backspace") && state.selected) { event.preventDefault(); entry.session.commit(removeClip(timeline, state.selected)); }
                else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b" && state.selected) { event.preventDefault(); entry.session.commit(splitClip(timeline, state.selected, state.time)); }
                else if (event.key === "Home" || event.key === "End") {
                    event.preventDefault();
                    entry.session.setTransport({ time: event.key === "Home" ? 0 : timelineDuration(timeline), playing: false });
                }
                else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                    event.preventDefault();
                    const direction = event.key === "ArrowRight" ? 1 : -1;
                    const visual = visualSegments(timeline).find(item => item.clip.id === state.selected);
                    const floating = [...timeline.audio, ...timeline.text].find(item => item.id === state.selected);
                    if (visual && event.shiftKey) {
                        const index = timeline.visual.indexOf(visual.clip);
                        const nextIndex = index + direction;
                        if (nextIndex >= 0 && nextIndex < timeline.visual.length) { const clips = [...timeline.visual]; [clips[index], clips[nextIndex]] = [clips[nextIndex], clips[index]]; entry.session.commit({ ...timeline, visual: clips }); }
                    } else if (floating) entry.session.commit(moveClip(timeline, floating.id, floating.start + direction * (event.shiftKey ? 1 : 1 / 30)));
                    else entry.session.setTransport({ time: Math.max(0, Math.min(timelineDuration(timeline), state.time + direction * (event.shiftKey ? 1 : 1 / 30))), playing: false });
                }
            }}>
            {compact && (entry.error || error) && <button className="ve-button ve-node-error" onClick={ctx.openPanel}>{error || entry.error}</button>}
            <input ref={input} hidden type="file" multiple accept="image/*,video/*,audio/*" onChange={event => {
                const files = [...event.target.files ?? []];
                event.target.value = "";
                setImporting(true);
                void (async () => { for (const file of files) await addFile(file); })().catch(report).finally(() => setImporting(false));
            }} />
            {children}
        </div>
    </EditorContext.Provider>;
}

export function useEditor() {
    const state = useContext(EditorContext);
    if (!state) throw new Error("缺少视频编辑上下文");
    return state;
}

export function useTransport<T = Transport>(selector?: (transport: Transport) => T) {
    const { session } = useEditor();
    return useSyncExternalStore(session.subscribeTransport, () => selector ? selector(session.getTransport()) : session.getTransport() as T);
}

export function useAssetUrl(asset: TimelineAsset | undefined) {
    const { session, read, ctx, report } = useEditor();
    const [url, setUrl] = useState("");
    useEffect(() => {
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, ctx.scope.signal, session.signal]);
        let resource = "";
        setUrl("");
        if (asset) void read(asset, signal).then(blob => {
            signal.throwIfAborted();
            resource = URL.createObjectURL(blob);
            setUrl(resource);
        }).catch(reason => { if (!signal.aborted) report(reason); });
        return () => { controller.abort(); if (resource) URL.revokeObjectURL(resource); };
    }, [asset?.slot, session, ctx.scope.signal]);
    return url;
}

export function togglePlayback(editor: Pick<EditorState, "session" | "ctx">) {
    const transport = editor.session.getTransport();
    const duration = timelineDuration(editor.session.getSnapshot().timeline);
    if (!duration || transport.busy) return;
    editor.session.setTransport({ playing: !transport.playing, time: transport.time >= duration ? 0 : transport.time, owner: editor.ctx.scope.viewId ?? "editor" });
}
