import { Box } from "lucide-react";
import type { CanvasNodeContentProps, CanvasNodeDefinition } from "@infinite-canvas/plugin-sdk";
import { imageNodeDefaultSize } from "@infinite-canvas/plugin-sdk/builtin";
import { NodeAgentStatus, useNodeAgentPreviewKey } from "@infinite-canvas/plugin-sdk/ui/node-agent-status";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { lazy, Suspense, useEffect, useState } from "react";
import type { SavedView } from "../session";
import { stageImport } from "./model-import";
import { sketchupType } from "./model-resource";

const ViewerPanel = lazy(() => import("./viewer-panel"));

function SketchUpContent({ ctx }: CanvasNodeContentProps) {
    const { images, node, scope } = ctx;
    const view = node.metadata?.sketchupView as SavedView | undefined;
    const previewKey = useNodeAgentPreviewKey(ctx);
    const storageKey = node.metadata?.mediaKind === "image" ? previewKey : undefined;
    const [preview, setPreview] = useState<{ key: string; url: string } | null>(null);
    const previewUrl = preview?.key === storageKey ? preview?.url : undefined;

    useEffect(() => {
        if (!storageKey) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, scope.signal]);
        let url: string | undefined;
        void (async () => {
            try {
                const image = await images.preview(storageKey, signal) ?? await images.read(storageKey, undefined, signal);
                signal.throwIfAborted();
                url = URL.createObjectURL(image);
                setPreview({ key: storageKey, url });
            } catch (error) {
                if (!signal.aborted) console.error("[sketchup-viewer] 读取视角缩略图失败", error);
            }
        })();
        return () => {
            controller.abort();
            if (url) URL.revokeObjectURL(url);
        };
    }, [images, scope.signal, storageKey]);

    if (previewUrl) return <button type="button" aria-label="打开查看器" title={view?.name}
        className="sketchup-node-preview size-full cursor-pointer rounded-[inherit]"
        onClick={event => { if (event.detail === 0) ctx.openPanel(); }}>
        <img src={previewUrl} className="size-full object-cover" alt="" draggable={false} onError={() => setPreview(null)} />
    </button>;

    return <div className="flex size-full min-w-0 flex-col items-center justify-center gap-3 px-4" style={{ color: ctx.theme.node.text }}>
        <Box size={32} aria-hidden style={{ color: ctx.theme.node.muted }} />
        <p className="m-0 max-w-full truncate text-sm" title={view?.name}>{view?.name ?? "打开 .skp 或 .glb 模型"}</p>
        <Button type="button" variant="outline" onPointerDown={event => event.stopPropagation()}
            onMouseDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); ctx.openPanel(); }}>打开查看器</Button>
    </div>;
}

export const sketchup: CanvasNodeDefinition = {
    stageImport,
    async exportSkp(file, signal) {
        const { convertModel } = await import("../viewer/download-model");
        return convertModel(file.name, file, "skp", document, signal);
    },
    type: sketchupType, title: "SketchUp 查看器", description: "打开模型、调整视角并将缩略图接入画布",
    icon: <Box />, defaultSize: imageNodeDefaultSize,
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    panelPresentation: "fullscreen", inlinePanel: true,
    Content: props => <div className="relative size-full rounded-[inherit]">
        <SketchUpContent {...props} /><NodeAgentStatus ctx={props.ctx} />
    </div>,
    onDoubleClick: ctx => { ctx.openPanel(); return true; },
    Panel: props => <Suspense fallback={<div className="grid h-full place-content-center gap-3 text-center" role="status">
        正在打开 SketchUp 查看器…<Button onClick={props.inline?.minimize ?? props.onClose} variant="ghost">返回画布</Button>
    </div>}><ViewerPanel {...props} /></Suspense>,
};
