import { Box } from "lucide-react";
import type { CanvasNodeDefinition } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { lazy, Suspense } from "react";
import type { SavedView } from "../session";

const ViewerPanel = lazy(() => import("./viewer-panel"));

export const sketchup: CanvasNodeDefinition = {
    type: "sketchup-viewer:model", title: "SketchUp 查看器", description: "打开模型、调整视角并截图到画布",
    icon: <Box />, defaultSize: { width: 320, height: 200 },
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    panelPresentation: "fullscreen",
    Content: ({ ctx }) => {
        const view = ctx.node.metadata?.sketchupView as SavedView | undefined;
        return <div className="flex h-full w-full min-w-0 flex-col items-center justify-center gap-3 px-4" style={{ color: ctx.theme.node.text }}>
            <Box size={32} aria-hidden style={{ color: ctx.theme.node.muted }} />
            <p className="m-0 max-w-full truncate text-sm" title={view?.name}>{view?.name ?? "打开 .skp 或 .glb 模型"}</p>
            <Button type="button" variant="outline" onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => {
                event.stopPropagation();
                ctx.openPanel();
            }}>打开查看器</Button>
        </div>;
    },
    Panel: props => <Suspense fallback={<div className="grid h-full place-content-center gap-3 text-center" role="status">
        正在打开 SketchUp 查看器…<Button onClick={props.onClose} variant="ghost">返回画布</Button>
    </div>}><ViewerPanel {...props} /></Suspense>,
};
