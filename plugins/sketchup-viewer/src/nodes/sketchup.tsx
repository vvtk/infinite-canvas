import { Box } from "lucide-react";
import type { CanvasNodeContentProps, CanvasNodeDefinition } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { lazy, Suspense, useEffect, useState } from "react";
import type { SavedView } from "../session";
import { sketchupType } from "./model-resource";

const ViewerPanel = lazy(() => import("./viewer-panel"));

function SketchUpContent({ ctx }: CanvasNodeContentProps) {
    const { images, node, scope } = ctx;
    const view = node.metadata?.sketchupView as SavedView | undefined;
    const storageKey = node.metadata?.mediaKind === "image" ? node.metadata.storageKey : undefined;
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

    return <div className={`flex h-full w-full min-w-0 flex-col items-center justify-center ${previewUrl ? "p-2" : "gap-3 px-4"}`} style={{ color: ctx.theme.node.text }}>
        {!previewUrl && <>
            <Box size={32} aria-hidden style={{ color: ctx.theme.node.muted }} />
            <p className="m-0 max-w-full truncate text-sm" title={view?.name}>{view?.name ?? "打开 .skp 或 .glb 模型"}</p>
        </>}
        <Button type="button" variant={previewUrl ? "ghost" : "outline"} title={previewUrl ? view?.name : undefined}
            aria-label="打开查看器" className={previewUrl ? "h-full min-h-0 w-full rounded-lg p-0 hover:bg-transparent" : undefined}
            onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => {
                event.stopPropagation();
                ctx.openPanel();
            }}>
            {previewUrl ? <img src={previewUrl} className="size-full object-contain" alt="" draggable={false} onError={() => setPreview(null)} /> : "打开查看器"}
        </Button>
    </div>;
}

export const sketchup: CanvasNodeDefinition = {
    type: sketchupType, title: "SketchUp 查看器", description: "打开模型、调整视角并将缩略图接入画布",
    icon: <Box />, defaultSize: { width: 320, height: 200 },
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    panelPresentation: "fullscreen",
    Content: SketchUpContent,
    Panel: props => <Suspense fallback={<div className="grid h-full place-content-center gap-3 text-center" role="status">
        正在打开 SketchUp 查看器…<Button onClick={props.onClose} variant="ghost">返回画布</Button>
    </div>}><ViewerPanel {...props} /></Suspense>,
};
