import { Scissors } from "lucide-react";
import type { CanvasNodeContext, CanvasNodeDefinition } from "@infinite-canvas/plugin-sdk";
import { VideoEditDialog } from "../components/video-edit-dialog";
import { EditorProvider } from "../components/editor-context";
import { TimelineView } from "../components/timeline-view";
import { CanvasPreview } from "../components/video-preview";

function Editor({ ctx }: { ctx: CanvasNodeContext }) {
    return <EditorProvider ctx={ctx} compact><CanvasPreview /><TimelineView /></EditorProvider>;
}

export const editor: CanvasNodeDefinition = {
    type: "video-edit:editor",
    title: "视频编辑",
    description: "图片、视频、音频与字幕时间线，预览并导出 MP4",
    icon: <Scissors size={16} />,
    defaultSize: { width: 1200, height: 220 },
    defaultMetadata: {},
    Content: Editor,
    Panel: VideoEditDialog,
    panelPresentation: "fullscreen",
    contentOverflow: "visible",
    appearance: { background: "transparent", border: "normal", bottomGradient: false },
    onDoubleClick: ctx => { ctx.openPanel(); return true; },
};
