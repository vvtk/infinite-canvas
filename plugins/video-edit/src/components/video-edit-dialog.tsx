import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { CanvasNodePanelProps } from "@infinite-canvas/plugin-sdk";
import { EditorProvider, useEditor, useTransport } from "./editor-context";
import { AssetLibrary } from "./asset-library";
import { VideoPreview } from "./video-preview";
import { TimelineView } from "./timeline-view";
import { ToolButton } from "./tool-button";
import { ExportControl } from "./export-control";

function Workspace({ onClose }: { onClose(): void }) {
    const editor = useEditor();
    const { session } = editor;
    const busy = useTransport(value => value.busy);
    const phase = useTransport(value => value.phase);
    const root = useRef<HTMLDivElement>(null);
    const [libraryWidth, setLibraryWidth] = useState(360);
    const [timelineHeight, setTimelineHeight] = useState(218);
    const [library, setLibrary] = useState(true);
    const [bounds, setBounds] = useState({ width: 1242, height: 668 });
    useEffect(() => {
        const observer = new ResizeObserver(entries => setBounds({ width: entries[0].contentRect.width, height: entries[0].contentRect.height }));
        if (root.current) observer.observe(root.current);
        return () => observer.disconnect();
    }, []);
    async function close() {
        session.exportJob?.abort();
        session.setTransport({ playing: false });
        try { await session.flush(); onClose(); } catch (reason) { editor.report(reason); }
    }
    const resize = (event: React.PointerEvent, direction: "x" | "y") => {
        const element = event.currentTarget as HTMLElement;
        element.setPointerCapture(event.pointerId);
        const start = direction === "x" ? event.clientX : event.clientY;
        const initial = direction === "x" ? libraryWidth : timelineHeight;
        element.onpointermove = event => direction === "x" ? setLibraryWidth(Math.max(200, Math.min(bounds.width * 0.6, initial + event.clientX - start))) : setTimelineHeight(Math.max(120, Math.min(bounds.height - 180, initial + start - event.clientY)));
        element.onpointerup = element.onpointercancel = () => { element.onpointermove = null; element.onpointerup = null; element.onpointercancel = null; };
    };
    return <div ref={root} className="flex h-full min-h-0 flex-col" tabIndex={-1} onKeyDown={event => {
        if (event.defaultPrevented) return;
        const separator = event.target as HTMLElement;
        if (separator.getAttribute("role") === "separator" && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
            event.preventDefault();
            if (separator.getAttribute("aria-orientation") === "vertical") setLibraryWidth(value => Math.max(200, Math.min(bounds.width * 0.6, value + (event.key === "ArrowRight" ? 10 : -10))));
            else setTimelineHeight(value => Math.max(120, Math.min(bounds.height - 180, value + (event.key === "ArrowUp" ? 10 : -10))));
        }
        if (event.key === "Escape") { event.preventDefault(); void close(); }
    }}>
        <header className="ve-header"><h2>时间线</h2><div className="ve-actions"><ExportControl /><ToolButton label="关闭时间线编辑器" onClick={() => void close()}><X size={18} /></ToolButton></div></header>
        <div className="ve-workspace">
            {library && <AssetLibrary width={Math.min(libraryWidth, bounds.width * 0.6)} onResize={event => resize(event, "x")} onHide={() => setLibrary(false)} />}
            <VideoPreview />
        </div>
        {editor.error && <div role="alert" className="ve-status">{editor.error}{editor.dirty && <button className="ve-button" onClick={() => { void session.flush().then(editor.clearError).catch(editor.report); }}>重试保存</button>}<button className="ve-button" onClick={editor.clearError}>关闭提示</button></div>}
        {editor.saving && <div role="status" className="ve-status">正在保存…</div>}
        {phase && <div role="status" className="ve-status">{phase}{busy && <button className="ve-button" onClick={() => session.exportJob?.abort()}>取消导出</button>}</div>}
        <TimelineView height={Math.min(timelineHeight, Math.max(120, bounds.height - 180))} onResize={event => resize(event, "y")} onLibrary={!library ? () => setLibrary(true) : undefined} />
    </div>;
}

export function VideoEditDialog({ ctx, onClose }: CanvasNodePanelProps) {
    return <EditorProvider ctx={ctx}><Workspace onClose={onClose} /></EditorProvider>;
}
