import { definePlugin, type CanvasNodeContext } from "@infinite-canvas/plugin-sdk";

function VideoEditor({ ctx }: { ctx: CanvasNodeContext }) {
    const { node, theme, openVideoEditor } = ctx;
    return (
        <div className="flex h-full flex-col items-center justify-center gap-4 p-4 text-center" style={{ color: theme.node.text }}>
            <p className="text-sm" style={{ color: theme.node.muted }}>
                {openVideoEditor ? "连接上游视频，裁剪或按顺序合并。" : "请更新画布以启用视频剪辑。"}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
                {node.metadata?.videoEditRecipe ? (
                    <EditorButton ctx={ctx} onClick={() => openVideoEditor?.()}>恢复上次设置</EditorButton>
                ) : null}
                <EditorButton ctx={ctx} onClick={() => openVideoEditor?.("trim")}>裁剪视频</EditorButton>
                <EditorButton ctx={ctx} onClick={() => openVideoEditor?.("merge")}>合并视频</EditorButton>
            </div>
        </div>
    );
}

function EditorButton({ ctx, children, onClick }: { ctx: CanvasNodeContext; children: string; onClick: () => void }) {
    return (
        <button
            type="button"
            className="rounded-md border px-3 py-1.5 text-sm transition-opacity hover:opacity-75 disabled:opacity-50"
            style={{ borderColor: ctx.theme.node.stroke, background: ctx.theme.toolbar.activeBg }}
            disabled={!ctx.openVideoEditor}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => { event.stopPropagation(); onClick(); }}
        >
            {children}
        </button>
    );
}

export default definePlugin({
    id: "video-edit",
    name: "视频剪辑",
    version: "1.0.0",
    description: "在浏览器中裁剪、合并画布视频，并通过剪辑节点复用设置",
    nodes: [{
        type: "video-edit:editor",
        title: "视频剪辑",
        icon: "✂️",
        defaultSize: { width: 340, height: 180 },
        defaultMetadata: {},
        hidePanel: true,
        Content: VideoEditor,
    }],
});
