import { createContext, useContext, useEffect, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { timelineDuration, type TimelineAsset } from "@infinite-canvas/video-runtime/timeline";
import { useTimeline } from "../lib/use-timeline";
import { appendAsset } from "../lib/timeline";
import { inspectMedia, readCanvasAsset, type CanvasAsset } from "../lib/media";
import "./editor.css";
import type { Transport } from "../lib/session";

type EditorState = ReturnType<typeof useTimeline> & {
    ctx: CanvasNodeContext;
    compact: boolean;
    error: string;
    report(reason: unknown): void;
    addFile(file: File): Promise<void>;
    addSource(source: CanvasAsset): Promise<void>;
    append(asset: TimelineAsset): void;
};
const EditorContext = createContext<EditorState | null>(null);

export function EditorProvider({ ctx, compact = false, children }: { ctx: CanvasNodeContext; compact?: boolean; children: ReactNode }) {
    const entry = useTimeline(ctx);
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
        entry.session.files.set(asset.slot, file);
        append(asset);
        await entry.session.flush();
    }
    useEffect(() => {
        if (!compact) entry.session.setTransport({ playing: false, owner: ctx.scope.viewId ?? "editor" });
        return () => { if (entry.session.getTransport().owner === (ctx.scope.viewId ?? "editor")) entry.session.setTransport({ playing: false }); };
    }, [entry.session, compact, ctx.scope.viewId]);
    const theme = ctx.theme;
    const style = {
        "--ve-bg": theme.canvas.background, "--ve-panel": theme.node.panel, "--ve-surface": theme.toolbar.panel,
        "--ve-text": theme.node.text, "--ve-muted": theme.node.muted, "--ve-line": theme.node.stroke,
        "--ve-hover": theme.toolbar.itemHover, "--ve-accent": theme.node.activeStroke,
    } as CSSProperties;
    return <EditorContext.Provider value={{ ...entry, ctx, compact, error: error || entry.error, report, addFile, addSource, append }}>
        <div className={`ve-editor ${compact ? "ve-compact" : "ve-full"}`} style={style} data-canvas-shortcuts-ignore data-canvas-no-zoom
            onPointerDown={event => { if (!compact || (event.target as HTMLElement).closest("button,input,select,textarea,[role=slider],.ve-scroll,[role=separator],.ve-preview")) event.stopPropagation(); }}
            onMouseDown={event => { if (!compact || (event.target as HTMLElement).closest("button,input,select,textarea,[role=slider],.ve-scroll,[role=separator],.ve-preview")) event.stopPropagation(); }}
            onDoubleClick={event => { event.stopPropagation(); if (compact && !(event.target as HTMLElement).closest("button,input,select,textarea")) ctx.openPanel(); }} onWheel={event => event.stopPropagation()}>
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

export function togglePlayback(editor: EditorState) {
    const transport = editor.session.getTransport();
    const duration = timelineDuration(editor.session.getSnapshot().timeline);
    if (!duration || transport.busy) return;
    editor.session.setTransport({ playing: !transport.playing, time: transport.time >= duration ? 0 : transport.time, owner: editor.ctx.scope.viewId ?? "editor" });
}
