import { useEffect, useRef, useState } from "react";
import { Keyboard, X } from "lucide-react";
import { Popover } from "radix-ui";
import type { CanvasNodePanelProps } from "@infinite-canvas/plugin-sdk";
import { EditorProvider, useEditor, useTransport } from "./editor-context";
import { AssetLibrary } from "./asset-library";
import { VideoPreview } from "./video-preview";
import { TimelineView } from "./timeline-view";
import { ToolButton } from "./tool-button";
import { ExportControl } from "./export-control";

const shortcuts = [
    ["播放 / 暂停", "Space"],
    ["跳到开头 / 结尾", "Home / End"],
    ["播放头逐帧移动", "← / →"],
    ["调整主轨片段顺序", "Shift + ← / →"],
    ["移动音频或文字片段", "← / → · Shift 每次 1 秒"],
    ["分割所选片段", "Ctrl / ⌘ B"],
    ["删除所选片段", "Delete / Backspace"],
    ["撤销", "Ctrl / ⌘ Z"],
    ["重做", "Ctrl / ⌘ Shift Z"],
    ["保存", "Ctrl / ⌘ S"],
    ["缩放时间线", "Ctrl / ⌘ + 滚轮"],
    ["关闭浮层或编辑器", "Esc"],
];

function Workspace({ onClose }: { onClose(): void }) {
    const editor = useEditor();
    const { session } = editor;
    const phase = useTransport(value => value.exportOpen || value.busy ? "" : value.phase);
    const requested = useTransport(value => value.libraryRequested);
    const root = useRef<HTMLDivElement>(null);
    const [libraryWidth, setLibraryWidth] = useState(360);
    const [timelineHeight, setTimelineHeight] = useState(218);
    const [library, setLibrary] = useState(true);
    useEffect(() => { if (requested) setLibrary(true); }, [requested]);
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
        <header className="ve-header">
            <h2>时间线</h2>
            <div className="ve-actions">
                <Popover.Root>
                    <Popover.Trigger asChild><ToolButton label="键盘快捷键"><Keyboard size={16} /></ToolButton></Popover.Trigger>
                    <Popover.Content className="ve-shortcuts" align="end" sideOffset={10} collisionPadding={12} aria-label="键盘快捷键"
                        onEscapeKeyDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
                        <h3>键盘快捷键</h3>
                        {shortcuts.map(([label, keys]) => <div key={label}><span>{label}</span><kbd>{keys}</kbd></div>)}
                    </Popover.Content>
                </Popover.Root>
                <ExportControl />
                <ToolButton label="关闭时间线编辑器" onClick={() => void close()}><X size={18} /></ToolButton>
            </div>
        </header>
        <div className="ve-workspace">
            {library && <AssetLibrary width={Math.min(libraryWidth, bounds.width * 0.6)} onResize={event => resize(event, "x")} onHide={() => setLibrary(false)} />}
            <VideoPreview />
        </div>
        {editor.error && <div role="alert" className="ve-status">{editor.error}{editor.dirty && <button className="ve-button" onClick={() => { void session.flush().then(editor.clearError).catch(editor.report); }}>重试保存</button>}<button className="ve-button" onClick={editor.clearError}>关闭提示</button></div>}
        {editor.saving && !editor.error && <div role="status" className="ve-status">正在保存…</div>}
        {phase && !editor.saving && !editor.error && <div role="status" className="ve-status">{phase}<ToolButton label="关闭提示" onClick={() => session.setTransport({ phase: "" })}><X size={14} /></ToolButton></div>}
        <TimelineView height={Math.min(timelineHeight, Math.max(120, bounds.height - 180))} onResize={event => resize(event, "y")} onLibrary={!library ? () => setLibrary(true) : undefined} />
    </div>;
}

export function VideoEditDialog({ ctx, onClose }: CanvasNodePanelProps) {
    return <EditorProvider ctx={ctx}><Workspace onClose={onClose} /></EditorProvider>;
}
