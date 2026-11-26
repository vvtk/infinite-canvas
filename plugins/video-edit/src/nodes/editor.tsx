import { Scissors } from "lucide-react";
import { useSyncExternalStore } from "react";
import type { CanvasNodeContext, CanvasNodeDefinition } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { VideoEditDialog } from "../components/video-edit-dialog";
import { readRecipe, videoSources } from "../lib/recipe";

function Editor({ ctx }: { ctx: CanvasNodeContext }) {
    useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const sources = videoSources(ctx.getUpstream());
    const recipe = readRecipe(ctx.node.metadata?.videoEditRecipe);
    return <div className="flex h-full flex-col justify-center gap-3 px-3" style={{ color: ctx.theme.node.text }}>
        <div className="flex items-center gap-2 font-medium"><Scissors size={16} />视频剪辑</div>
        <span className="text-xs" style={{ color: ctx.theme.node.muted }}>上游视频 {sources.length} 段 · {recipe?.kind === "merge" ? "顺序合并" : "区间裁剪"}</span>
        <Button variant="ghost" onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); ctx.openPanel(); }}>打开剪辑设置</Button>
    </div>;
}

export const editor: CanvasNodeDefinition = {
    type: "video-edit:editor",
    title: "视频剪辑",
    description: "连接视频后裁剪或按顺序合并，输出 MP4",
    icon: <Scissors size={16} />,
    defaultSize: { width: 340, height: 180 },
    defaultMetadata: {},
    Content: Editor,
    Panel: VideoEditDialog,
    panelPresentation: "fullscreen",
    onDoubleClick: ctx => { ctx.openPanel(); return true; },
};
