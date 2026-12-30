import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { ChevronLeft, ChevronRight, Download, ZoomIn, ZoomOut } from "lucide-react";
import { saveAs } from "file-saver";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { AgentDocument } from "@infinite-canvas/shared/agent-document";
import { documentBlob } from "@workbench/services/agent/documents";
import type { DocumentReader } from "@workbench/services/agent/document-reader";

const usePreview = create<{ file?: AgentDocument }>(() => ({}));
export function previewDocument(file: AgentDocument) { usePreview.setState({ file }); }

export function DocumentPreview() {
    const file = usePreview(s => s.file);
    return <Dialog open={!!file} onOpenChange={open => { if (!open) usePreview.setState({ file: undefined }); }}>
        {file && <DialogContent key={file.storageKey} aria-describedby={undefined} data-canvas-no-zoom data-canvas-shortcuts-ignore
            className="z-[1300] flex h-[90dvh] w-[94vw] flex-col gap-3 p-4 sm:max-w-[94vw]" onWheel={e => e.stopPropagation()}>
            <DocumentPages file={file} />
        </DialogContent>}
    </Dialog>;
}
function DocumentPages({ file }: { file: AgentDocument }) {
    const [reader, setReader] = useState<DocumentReader>();
    const [page, setPage] = useState(1), [zoom, setZoom] = useState(1), [range, setRange] = useState("");
    const [status, setStatus] = useState("正在打开文档…");
    const view = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const controller = new AbortController();
        let current: DocumentReader | undefined;
        void import("@workbench/services/agent/document-reader").then(m => m.openDocument(file, controller.signal)).then(value => {
            if (controller.signal.aborted) return value.destroy();
            current = value;
            setReader(value);
        }).catch(e => { if (!controller.signal.aborted) setStatus(e.message); });
        return () => { controller.abort(); current?.destroy(); };
    }, [file]);
    useEffect(() => {
        if (!reader) return;
        let active = true;
        setStatus("正在渲染…");
        view.current?.replaceChildren();
        void reader.render({ page, range }).then(canvas => {
            if (!active || !view.current) return;
            canvas.style.width = "100%";
            view.current.replaceChildren(canvas);
            view.current.parentElement?.scrollTo(0, 0);
            setStatus("");
        }).catch(() => { if (active) setStatus("页面渲染失败，请核对选区或下载原件查看。"); });
        return () => { active = false; };
    }, [reader, page, range]);
    return <>
        <DialogTitle className="truncate pr-9 text-sm" title={file.name}>{file.name}</DialogTitle>
        <div className="flex flex-wrap items-center gap-1 text-xs">
            {reader && <>
                <Button variant="ghost" size="icon-sm" aria-label="上一页" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft /></Button>
                {reader.sheets ? <select aria-label="工作表" className="max-w-48 bg-background p-1" value={page} onChange={e => setPage(Number(e.target.value))}>
                    {reader.sheets.map((name, i) => <option key={i} value={i + 1}>{name}</option>)}
                </select> : <span>{page} / {reader.count}</span>}
                <Button variant="ghost" size="icon-sm" aria-label="下一页" disabled={page >= reader.count} onClick={() => setPage(page + 1)}><ChevronRight /></Button>
                {reader.sheets && <form onSubmit={e => { e.preventDefault(); setRange(String(new FormData(e.currentTarget).get("range")).trim()); }}>
                    <input name="range" aria-label="表格区域" placeholder="A1:F20" className="w-24 rounded border bg-transparent px-2 py-1" />
                    <Button size="sm" variant="ghost" type="submit">查看区域</Button>
                    <span className="text-muted-foreground">大表请分区查看</span>
                </form>}
                <Button variant="ghost" size="icon-sm" aria-label="缩小" onClick={() => setZoom(zoom / 1.25)}><ZoomOut /></Button>
                <button type="button" title="适应窗口" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
                <Button variant="ghost" size="icon-sm" aria-label="放大" onClick={() => setZoom(zoom * 1.25)}><ZoomIn /></Button>
            </>}
            <Button variant="ghost" className="ml-auto" size="sm" onClick={() => void documentBlob(file).then(blob => saveAs(blob, file.name)).catch(e => toast.error(e.message))}><Download />下载原件</Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto rounded-lg bg-muted p-2">
            {status && <p role="status" className="p-6 text-center text-sm text-muted-foreground">{status}</p>}
            <div ref={view} className="mx-auto" style={{ width: `${zoom * 100}%` }} />
        </div>
    </>;
}
