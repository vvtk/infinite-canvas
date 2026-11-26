import { definePlugin, useLayoutEffect, useState, type CanvasNodeContext, type CanvasVideoEditRecipe } from "@infinite-canvas/plugin-sdk";

const modes = [
    { kind: "trim", label: "裁剪" },
    { kind: "merge", label: "合并" },
] as const;
const size = { width: 340, height: 180 };
const formatSeconds = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 });

type EditKind = CanvasVideoEditRecipe["kind"];

function stopPropagation(event: { stopPropagation: () => void }) {
    event.stopPropagation();
}

function VideoEditor({ ctx }: { ctx: CanvasNodeContext }) {
    const { node, theme, openVideoEditor } = ctx;
    const sources = ctx.videoEditorSources ?? ctx.getUpstream().filter((item) => item.type === "video" && Boolean(item.metadata?.content));
    const saved = node.metadata?.videoEditRecipe;
    const [selectedMode, setSelectedMode] = useState<EditKind>();
    useLayoutEffect(() => setSelectedMode(undefined), [saved]);
    const mode = selectedMode ?? saved?.kind ?? (sources.length > 1 ? "merge" : "trim");
    const trim = mode === "trim";
    const recipe = saved?.kind === mode ? saved : undefined;
    const ready = Boolean(openVideoEditor) && sources.length >= (trim ? 1 : 2);
    const missingSource = recipe?.ids.some((id) => !sources.some((source) => source.id === id));
    const zoom = Math.min(1, node.width / size.width, node.height / size.height);
    const controlStyle = { background: theme.node.panel, borderColor: theme.node.stroke };

    let details = trim ? "选择视频与起止时间" : "选择片段与播放顺序";
    if (!openVideoEditor) details = "请更新画布以启用视频剪辑";
    else if (!ready) details = trim ? "请连接至少 1 段视频" : "请连接至少 2 段视频";
    else if (missingSource) details = "素材已变更，请重新选择";
    else if (trim && recipe?.range) details = `${formatSeconds.format(recipe.range.start)} – ${formatSeconds.format(recipe.range.end)} 秒`;
    else if (!trim && recipe) details = `已保存 ${recipe.ids.length} 段的播放顺序`;

    const openSettings = () => openVideoEditor?.(mode);
    return (
        <div aria-label="视频剪辑配置" className="flex h-full w-full flex-col gap-2 px-3 pb-3 pt-6 text-sm" style={{ color: theme.node.text, zoom }}>
            <div className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold">视频剪辑</span>
                <div role="group" aria-label="剪辑模式" className="flex shrink-0 items-center rounded-md p-0.5" style={{ background: theme.node.panel }}>
                    {modes.map(({ kind, label }) => (
                        <button
                            key={kind}
                            type="button"
                            aria-pressed={mode === kind}
                            className="cursor-pointer rounded px-3 py-0.5 text-xs hover:opacity-75"
                            style={{ background: mode === kind ? theme.toolbar.activeBg : undefined, color: mode === kind ? theme.node.text : theme.node.muted }}
                            onPointerDown={stopPropagation}
                            onMouseDown={stopPropagation}
                            onClick={(event) => { event.stopPropagation(); setSelectedMode(kind); }}
                        >
                            {label}
                        </button>
                    ))}
                </div>
            </div>
            <div className="flex items-center gap-2">
                <span role="status" className="inline-flex h-6 items-center gap-1 rounded-md border px-2 text-xs" style={{ borderColor: theme.node.stroke }}>
                    上游视频 <strong className="font-medium">{sources.length} 段</strong>
                </span>
            </div>
            <button
                type="button"
                disabled={!ready}
                aria-label={trim ? "裁剪设置" : "合并设置"}
                className="flex h-8 w-full shrink-0 items-center justify-between gap-2 rounded-lg border px-2 text-left text-xs enabled:cursor-pointer enabled:hover:opacity-75"
                style={controlStyle}
                onPointerDown={stopPropagation}
                onMouseDown={stopPropagation}
                onClick={(event) => { event.stopPropagation(); openSettings(); }}
            >
                <span className="shrink-0 font-medium">{trim ? "裁剪区间" : "合并顺序"}</span>
                <span className="flex min-w-0 items-center gap-2" style={{ color: theme.node.muted }}>
                    <span className="truncate" title={details}>{details}</span>
                    {ready ? <span aria-hidden="true">›</span> : null}
                </span>
            </button>
            <button
                type="button"
                disabled={!ready}
                className="h-8 w-full shrink-0 rounded-lg text-sm font-medium enabled:cursor-pointer enabled:hover:opacity-75"
                style={{ background: ready ? theme.node.activeStroke : theme.toolbar.activeBg, color: ready ? theme.node.panel : theme.node.placeholder }}
                onPointerDown={stopPropagation}
                onMouseDown={stopPropagation}
                onClick={(event) => { event.stopPropagation(); openSettings(); }}
            >
                <span aria-hidden="true" className="mr-1.5">▷</span>
                {trim ? "开始裁剪" : "开始合并"}
            </button>
        </div>
    );
}

export default definePlugin({
    id: "video-edit",
    name: "视频剪辑",
    version: "1.1.0",
    description: "在浏览器中裁剪、合并画布视频，并通过剪辑节点复用设置",
    nodes: [{
        type: "video-edit:editor",
        title: "视频剪辑",
        icon: "✂️",
        defaultSize: size,
        defaultMetadata: {},
        hidePanel: true,
        Content: VideoEditor,
    }],
});
