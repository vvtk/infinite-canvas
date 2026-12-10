import { Box, Download, FilePlus, PencilRuler, X } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import type { CanvasNodeContentProps, CanvasNodeDefinition, NodeToolContribution } from "@infinite-canvas/plugin-sdk";
import { imageNodeDefaultSize } from "@infinite-canvas/plugin-sdk/builtin";
import { NodeAgentStatus, useNodeAgentPreviewKey } from "@infinite-canvas/plugin-sdk/ui/node-agent-status";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { cadType, savedCad } from "./drawing";
import { chooseDrawingImport, takeDrawingImport } from "./import-drawing";
import { download } from "../editor/download";
import { rejectPendingCadSession } from "../agent/session";
import "../editor/editor.css";

const Editor = lazy(() => import("../editor/editor"));

function DrawingCard({ ctx }: CanvasNodeContentProps) {
    const { images, scope, theme } = ctx;
    const storageKey = useNodeAgentPreviewKey(ctx);
    const [preview, setPreview] = useState<{ key: string; url: string }>();
    const url = preview?.key === storageKey ? preview?.url : undefined;
    useEffect(() => {
        if (!storageKey) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([scope.signal, controller.signal]);
        let objectUrl: string | undefined;
        void (async () => {
            const image = await images.preview(storageKey, signal) ?? await images.read(storageKey, undefined, signal);
            signal.throwIfAborted();
            objectUrl = URL.createObjectURL(image);
            setPreview({ key: storageKey, url: objectUrl });
        })().catch(error => { if (!signal.aborted) console.error("[cadcraft] 读取缩略图失败", error); });
        return () => {
            controller.abort();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [images, scope.signal, storageKey]);
    if (url) return <button type="button" aria-label="打开 CADCraft" className="size-full" onClick={event => { if (event.detail === 0) ctx.openPanel(); }}>
        <img src={url} alt="图纸缩略图" draggable={false} className="size-full object-cover" onError={() => setPreview(undefined)} />
    </button>;

    return <div className="grid size-full place-content-center justify-items-center gap-3" style={{ color: theme.node.muted }}>
        <Box size={28} aria-hidden />
        <Button type="button" variant="ghost" onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
            onClick={event => { event.stopPropagation(); ctx.openPanel(); }}>打开 CADCraft</Button>
    </div>;
}

export const cadDrawing: CanvasNodeDefinition = {
    type: cadType, title: "CADCraft", icon: <PencilRuler />, description: "编辑 DXF 图纸，输出文件与当前视角的预览",
    defaultSize: imageNodeDefaultSize, appearance: { background: "fill", border: "normal", bottomGradient: false },
    panelPresentation: "fullscreen", inlinePanel: true, Content: props => <div className="relative size-full rounded-[inherit]">
        <DrawingCard {...props} /><NodeAgentStatus ctx={props.ctx} />
    </div>,
    onDoubleClick(ctx) { ctx.openPanel(); return true; },
    Panel: props => {
        const close = () => {
            takeDrawingImport(props.ctx);
            rejectPendingCadSession(props.ctx.scope.projectId, props.ctx.node.id, new Error("CAD 编辑器已关闭"));
            props.onClose();
        };
        return <Suspense fallback={<div className="flex h-full flex-col">
            <header className="cadcraft-editor-header" style={{ background: props.ctx.theme.node.panel, borderColor: props.ctx.theme.node.stroke }}>
                <Button className="cadcraft-editor-close" variant="ghost" size="icon-sm" aria-label="返回画布" title="返回画布" onClick={props.inline?.minimize ?? close}><X /></Button>
            </header>
            <div className="grid flex-1 place-content-center" role="status">正在打开 CADCraft…</div>
        </div>}><Editor {...props} onClose={close} /></Suspense>;
    },
};

export const editDrawing: NodeToolContribution = {
    resolve: ctx => ctx.node.type === cadType ? { title: "打开 CADCraft", label: "打开编辑", icon: <PencilRuler />, run: ctx.openPanel } : null,
};
export const importDrawingTool: NodeToolContribution = {
    resolve: ctx => ctx.node.type === cadType ? { title: "导入 CAD 图纸（DXF）", label: "导入 CAD", icon: <FilePlus />, run: () => chooseDrawingImport(ctx) } : null,
};
export const downloadDrawing: NodeToolContribution = {
    resolve(ctx) {
        const saved = savedCad(ctx.node);
        return saved ? { title: "下载节点中的 DXF", label: "下载 DXF", icon: <Download />, async run() {
            const blob = await ctx.media.read(saved.storageKey, undefined, ctx.scope.signal);
            ctx.scope.signal.throwIfAborted();
            download(blob, saved.name);
        } } : null;
    },
};
