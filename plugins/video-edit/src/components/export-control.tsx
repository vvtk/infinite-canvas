import { useEffect, useRef, useState } from "react";
import { ChevronDown, Download } from "lucide-react";
import { DropdownMenu, Popover } from "radix-ui";
import { canvasImportMedia } from "@infinite-canvas/plugin-sdk/builtin";
import { outputSize, timelineDuration } from "@infinite-canvas/video-runtime/timeline";
import { downloadFile, imageForEncoding, renderExportText, runTimelineExport } from "../lib/export";
import { exportSrt, readTimeline } from "../lib/timeline";
import { useEditor, useTransport } from "./editor-context";

export function ExportControl() {
    const editor = useEditor();
    const { session, ctx, timeline, report } = editor;
    const transport = useTransport();
    const [filename, setFilename] = useState(timeline.filename);
    const filenameInput = useRef<HTMLInputElement>(null);
    useEffect(() => setFilename(timeline.filename), [timeline.filename]);
    useEffect(() => () => session.exportJob?.abort(), [session]);
    const name = () => filename.replace(/[\\/:*?"<>|]/g, "_").trim().replace(/\.mp4$/i, "") || "时间线";
    async function submit() {
        if (session.exportJob || !timelineDuration(session.getSnapshot().timeline)) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, ctx.scope.signal, session.signal]);
        session.exportJob = controller;
        editor.clearError();
        session.setTransport({ busy: true, playing: false, phase: "保存时间线" });
        try {
            const current = session.getSnapshot().timeline;
            if (current.filename !== filename) session.commit({ ...current, filename });
            await session.flush();
            signal.throwIfAborted();
            const snapshot = readTimeline(session.getSnapshot().timeline);
            const { renderTimelineVideo } = await import("../lib/engine");
            signal.throwIfAborted();
            await runTimelineExport(snapshot, signal, phase => session.setTransport({ phase }), {
                read: editor.read, image: imageForEncoding, text: renderExportText, encode: renderTimelineVideo,
                deliver: async (file, signal) => {
                    signal.throwIfAborted();
                    if (snapshot.destination === "download") downloadFile(file, `${name()}.mp4`);
                    else await ctx.commands.execute(canvasImportMedia, { sourceNodeId: ctx.node.id, files: [new File([file], `${name()}.mp4`, { type: "video/mp4" })] }, { scope: ctx.scope, signal });
                },
            });
            session.setTransport({ exportOpen: false, phase: snapshot.destination === "canvas" ? "已导入画布" : "已下载 MP4" });
        } catch (reason) {
            if (!signal.aborted) report(reason);
            session.setTransport({ phase: signal.aborted ? "已取消导出" : "导出失败，可重试" });
        } finally {
            if (session.exportJob === controller) { session.exportJob = null; session.setTransport({ busy: false }); }
        }
    }
    const dimensions = outputSize(timeline);
    return <div className="ve-actions" style={{ gap: 0 }}><div className="ve-export-group">
        <Popover.Root open={transport.exportOpen} onOpenChange={open => { if (!transport.busy) session.setTransport({ exportOpen: open }); }}>
            <Popover.Trigger asChild><button className="ve-button ve-export" aria-label="导出时间线" disabled={!timelineDuration(timeline) || transport.busy}><Download size={16} />导出</button></Popover.Trigger>
            <Popover.Content className="ve-export-dialog" align="end" sideOffset={12} onOpenAutoFocus={event => { event.preventDefault(); requestAnimationFrame(() => filenameInput.current?.focus()); }} onEscapeKeyDown={event => { event.stopPropagation(); if (transport.busy) session.exportJob?.abort(); }} onInteractOutside={event => { if (transport.busy) event.preventDefault(); }}>
                <h3>导出设置</h3>
                <fieldset disabled={transport.busy}>
                    <label>文件名<input ref={filenameInput} value={filename} onChange={event => setFilename(event.target.value)} onBlur={() => { if (filename !== timeline.filename) session.commit({ ...session.getSnapshot().timeline, filename }); }} onKeyDown={event => {
                        if (event.key === "Enter") { event.preventDefault(); void submit(); }
                        if (event.key === "Escape") { event.preventDefault(); session.setTransport({ exportOpen: false }); }
                    }} /></label>
                    <label>导出位置<select value={timeline.destination} onChange={event => session.commit({ ...timeline, destination: event.target.value as typeof timeline.destination })}><option value="canvas">导入画布</option><option value="download">下载到本地</option></select></label>
                    <label>分辨率<select value={timeline.resolution} onChange={event => session.commit({ ...timeline, resolution: event.target.value as typeof timeline.resolution })}><option value="source">原始尺寸</option><option value="720">720p</option><option value="1080">1080p</option></select></label>
                    <p className="ve-muted" style={{ fontSize: 12 }}>MP4 · {dimensions.width} × {dimensions.height} · 30fps</p>
                </fieldset>
                {transport.phase && <p role="status" className="ve-muted" style={{ fontSize: 12 }}>{transport.phase}</p>}
                <div className="ve-actions" style={{ justifyContent: "flex-end", marginTop: 16 }}>
                    <button className="ve-button" onClick={() => { if (transport.busy) session.exportJob?.abort(); else session.setTransport({ exportOpen: false }); }}>{transport.busy ? "取消导出" : "取消"}</button>
                    <button className="ve-button" disabled={transport.busy} onClick={() => { void submit(); }}>确认</button>
                </div>
            </Popover.Content>
        </Popover.Root>
        <DropdownMenu.Root><DropdownMenu.Trigger asChild><button className="ve-button ve-export ve-icon" aria-label="更多导出方式" disabled={transport.busy}><ChevronDown size={14} /></button></DropdownMenu.Trigger>
            <DropdownMenu.Portal><DropdownMenu.Content className="z-[100] rounded-md border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md" sideOffset={6}>
                <DropdownMenu.Item disabled={!timeline.text.some(clip => clip.subtitle)} className="cursor-pointer rounded px-3 py-2 outline-none focus:bg-accent data-[disabled]:opacity-40" onSelect={() => { try { downloadFile(new Blob([exportSrt(timeline)], { type: "application/x-subrip;charset=utf-8" }), `${name()}.srt`); } catch (reason) { report(reason); } }}>导出字幕 SRT</DropdownMenu.Item>
            </DropdownMenu.Content></DropdownMenu.Portal>
        </DropdownMenu.Root>
        </div>
    </div>;
}
