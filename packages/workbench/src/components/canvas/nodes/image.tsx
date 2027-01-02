import { useCanvasPreferencesStore } from "@workbench/stores/use-canvas-preferences-store";
import { nodeContentScale } from "@workbench/lib/canvas/canvas-node-size";
import { ContextMenu } from "radix-ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { Brush, Camera, ChevronRight, Copy, Download, FolderPlus, Grid2x2, Image as ImageIcon, Layers, Maximize2, RefreshCw, Scissors, Star, Trash2, ZoomIn } from "lucide-react";
import { nanoid } from "nanoid";
import type { CanvasNodeContentProps, CanvasNodeToolbarItem, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import type { ScopeBinding } from "@infinite-canvas/plugin-sdk/runtime";
import { CanvasNodeType } from "@infinite-canvas/shared/canvas/schema/canvas";
import { CanvasNodeHoverToolbar } from "../canvas-node-hover-toolbar";
import { canvasApply, nodeOpenPanel, nodePreviewImage, nodeRetry } from "@infinite-canvas/plugin-sdk/builtin";
import { getPluginErrorMessage, PluginError } from "@infinite-canvas/shared/plugins";
import { executeNodeGeneration, hostActions } from "@workbench/lib/canvas/host-actions";
import { formatBytes } from "@workbench/lib/image-utils";
import { imagePackLayerCount } from "@workbench/lib/canvas/image-pack";
import { readNodeResource } from "@workbench/lib/canvas/node-registry";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { loadImagePreview, previewUrlFor, subscribeImagePreviews, getImagePreviewRevision } from "@workbench/services/image-storage";
import { UpscaleProgress } from "./upscale-progress";
import { CanvasNodeBatchFrame } from "../canvas-node-batch-frame";
import { canvasContextMenuPanelClass, canvasMenuActionClass, canvasMenuIconClass } from "../canvas-menu-styles";
import { buildImageSlotCopy, buildImageSlotRemoval, buildImageSlotSelection } from "./image-transactions";

type ImageSlot = NonNullable<NonNullable<ReadonlyCanvasNode["metadata"]>["images"]>[number];
const selectionColor = "var(--canvas-node-activeStroke, #2f80ff)";

export function ImageContent({ ctx }: CanvasNodeContentProps) {
    const { node, theme, expanded: batchExpanded } = ctx;
    const hideImageBackground = useCanvasPreferencesStore((state) => state.hideImageBackground);
    const showImageInfo = useCanvasStore((state) => state.projects.find((project) => project.id === ctx.scope.projectId)?.showImageInfo);
    const resource = readNodeResource(node, "render", ctx.scope);
    const hasImage = resource?.kind === "image";
    const info = showImageInfo && hasImage ? <ImageInfoBar node={node} /> : null;
    const [failedPreview, setFailedPreview] = useState<string>();
    const [selectedSlot, setSelectedSlot] = useState<string>();
    useEffect(() => { if (!ctx.isSelected || !batchExpanded) setSelectedSlot(undefined); }, [ctx.isSelected, batchExpanded]);
    useEffect(() => { if (hasImage) void loadImagePreview(resource.storageKey); }, [hasImage, resource?.storageKey]);
    const run = async (action: () => Promise<unknown>) => {
        try { await action(); } catch (error) {
            if (!ctx.scope.signal.aborted && !(error instanceof PluginError && ["PLUGIN_INACTIVE", "PLUGIN_SCOPE_CLOSED", "PLUGIN_PROJECT_CHANGED"].includes(error.code))) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
        }
    };
    const currentNode = () => {
        const current = ctx.getNode(node.id);
        if (!current) throw new PluginError("PLUGIN_NOT_FOUND");
        return current;
    };
    const onViewBatchImage = (slotId?: string) => { void run(() => ctx.commands.execute(nodePreviewImage, { nodeId: node.id, slotId }, { scope: ctx.scope })); };
    const onOpenImage = (slotId?: string) => { void run(async () => {
        const current = currentNode();
        const images = current.metadata?.images || [];
        const image = images.find(item => item.id === (slotId ?? current.metadata?.primaryImageId ?? images[0]?.id));
        if (image?.pack) await hostActions.nodeOpenLayersEditor({ nodeId: node.id, slotId: image.id }, ctx.scope.signal);
        else await ctx.commands.execute(nodePreviewImage, { nodeId: node.id, slotId }, { scope: ctx.scope });
    }); };
    const onDownloadBatchImage = (slotId: string) => { void run(() => hostActions.nodeDownloadResource({ nodeId: node.id, slotId }, ctx.scope.signal)); };
    const onRetryBatchImage = (slotId?: string) => { void run(() => executeNodeGeneration(ctx, nodeRetry, { nodeId: node.id, slotId })); };
    const onSetBatchPrimary = (slotId: string) => { void run(() => ctx.commands.execute(canvasApply, { ops: [buildImageSlotSelection(currentNode(), slotId)] }, { scope: ctx.scope })); };
    const onDeleteBatchImage = (slotId: string) => { void run(async () => {
        const current = currentNode();
        if (current.metadata?.images?.find(image => image.id === slotId)?.status === "loading") return;
        const result = await ctx.commands.execute(canvasApply, { ops: [buildImageSlotRemoval(current, slotId)] }, { scope: ctx.scope });
        if ((result.nodes.find((item) => item.id === node.id)?.metadata?.images?.length || 0) < 2) ctx.setExpanded(false);
    }); };
    const onDuplicateBatchImage = (slotId: string) => { void run(async () => {
        const copy = buildImageSlotCopy(currentNode(), slotId, nanoid());
        await ctx.commands.execute(canvasApply, { ops: [{ type: "add_node", node: copy }], selection: { nodeIds: [copy.id], connectionId: null } }, { scope: ctx.scope });
        await ctx.commands.execute(nodeOpenPanel, { nodeId: copy.id }, { scope: ctx.scope });
    }); };
    const slotTools = (image: ImageSlot): CanvasNodeToolbarItem[] => {
        const target = { nodeId: node.id, slotId: image.id };
        const editor = (tool: "mask" | "crop" | "split" | "upscale" | "angle") => () => hostActions.nodeOpenImageEditor({ ...target, tool });
        return [
            { id: "builtin:image-delete", title: "删除这张图片", label: "删除", icon: <Trash2 />, danger: true, onClick: () => onDeleteBatchImage(image.id) },
            { id: "builtin:image-save-asset", title: "加入我的资产", label: "存资产", icon: <FolderPlus />, onClick: () => hostActions.nodeSaveAsset(target) },
            { id: "builtin:image-download", title: "下载图片", label: "下载", icon: <Download />, onClick: () => onDownloadBatchImage(image.id) },
            { id: "builtin:image-duplicate", title: "创建副本", label: "创建副本", icon: <Copy />, onClick: () => onDuplicateBatchImage(image.id) },
            ...(image.generation?.prompt ? [{ id: "builtin:image-copy-prompt", title: "复制生成该图片的提示词", label: "复制提示词", icon: <Copy />, onClick: () => hostActions.nodeCopyPrompt(target) }] : []),
            { id: "builtin:image-view", title: "查看图片详情", label: "查看大图", icon: <Maximize2 />, onClick: () => onViewBatchImage(image.id) },
            { id: "builtin:image-mask", title: "添加蒙版遮罩后局部修改", label: "局部编辑", icon: <Brush />, onClick: editor("mask") },
            { id: "builtin:image-crop", title: "裁剪并生成新节点", label: "裁剪", icon: <Scissors />, onClick: editor("crop") },
            { id: "builtin:image-split", title: "按行列切分图片", label: "切图", icon: <Grid2x2 />, onClick: editor("split") },
            { id: "builtin:image-layers", title: "拆分图片图层", label: "图层拆分", icon: <Layers />, onClick: () => hostActions.nodeOpenLayersEditor(target) },
            { id: "builtin:image-upscale", title: "放大与 AI 超分", label: "放大", icon: <ZoomIn />, onClick: editor("upscale") },
            { id: "builtin:image-angle", title: "生成角度", label: "多角度", icon: <Camera />, defaultVisible: false, onClick: editor("angle") },
            ...(image.id !== primaryImageId ? [{ id: "builtin:image-primary", title: "设为主图", label: "设为主图", icon: <Star />, onClick: () => onSetBatchPrimary(image.id) }] : []),
        ];
    };
    const onToggleBatch = () => {
        try { ctx.setExpanded(!batchExpanded); } catch (error) { if (!ctx.scope.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); }
    };
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const images = node.metadata?.images || [];
    const batchCount = images.length;
    const isBatchRoot = batchCount > 1;
    const primaryImageId = node.metadata?.primaryImageId || images[0]?.id;
    const primaryImage = images.find((image) => image.id === primaryImageId);
    const selectedSecondaryId = images.find((image) => image.id === selectedSlot && image.id !== primaryImageId)?.id;
    const primarySource = hasImage ? previewUrlFor(resource.storageKey) : undefined;

    let content;
    if (node.metadata?.upscale && node.metadata.status === "loading" && !hasImage) content = <UpscaleProgress ctx={ctx} />;
    else if (!isBatchRoot && !primaryImage?.pack && node.metadata?.status === "loading" && !(node.metadata.layerSplitSource && hasImage)) content = (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.activeStroke }}>
            <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />
            <span className="text-[10px] tracking-[0.2em]">生成中</span>
        </div>
    );
    else if (!isBatchRoot && !primaryImage?.pack && node.metadata?.status === "error") content = (
        <div className="flex max-w-[260px] flex-col items-center gap-3 px-5 text-center">
            <div className="text-xs leading-5 text-red-300">{node.metadata.errorDetails || "生成失败"}</div>
            <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onClick={(event) => { event.stopPropagation(); onRetryBatchImage(); }} onMouseDown={(event) => event.stopPropagation()}>
                <RefreshCw className="size-3.5" />{node.metadata.tasks?.length ? "查询原任务" : "重试"}
            </button>
        </div>
    );
    else if (!isBatchRoot && !primaryImage?.pack && !hasImage) content = <div className="flex h-full w-full flex-col items-center justify-center gap-3" style={{ color: theme.node.placeholder, zoom: nodeContentScale(node.width, node.height) }}>
        <ImageIcon className="size-7 opacity-35" />
        <span className="text-sm">空图片节点</span>
    </div>;

    else content = (
        <CanvasNodeBatchFrame image batchCount={batchCount} expanded={batchExpanded} packCount={imagePackLayerCount(primaryImage?.pack)}>
            {batchExpanded
                ? images
                      .filter((image) => image.id !== primaryImageId)
                      .map((image, index) => <ExpandedImageCard key={image.id} node={node} image={image} index={index} scope={ctx.scope} selected={ctx.isSelected && selectedSecondaryId === image.id} tools={selectedSecondaryId === image.id ? slotTools(image) : undefined} onSelect={() => setSelectedSlot(image.id)} onView={() => onOpenImage(image.id)} onSetPrimary={() => onSetBatchPrimary(image.id)} onDuplicate={() => onDuplicateBatchImage(image.id)} onRetry={() => onRetryBatchImage(image.id)} onDelete={() => onDeleteBatchImage(image.id)} />)
                : null}
            <div className="relative h-full w-full overflow-hidden rounded-3xl" style={{ background: hasImage && !hideImageBackground ? theme.node.fill : "transparent" }} onClick={() => setSelectedSlot(undefined)}>
                {primarySource && primarySource !== failedPreview ? (
                    <img
                        src={primarySource}
                        alt={node.title}
                        draggable={false}
                        onDragStart={(event) => event.preventDefault()}
                        onError={() => setFailedPreview(primarySource)}
                        className="pointer-events-none block h-full w-full select-none object-contain"
                    />
                ) : hasImage ? <div className="grid size-full place-items-center" title="双击查看图片"><ImageIcon className="size-6 opacity-40" /></div> : (
                    <ImageSlotStatus image={primaryImage} />
                )}
            </div>
            {primaryImage?.pack ? <ImagePackCount image={primaryImage} /> : null}
            {(batchExpanded || !isBatchRoot && node.metadata?.status === "success") && ctx.isSelected && !selectedSecondaryId && hasImage && primaryImage ? (
                <CanvasNodeHoverToolbar
                    node={{ id: node.id, type: CanvasNodeType.Image, title: node.title, width: node.width, height: node.height, position: { x: 0, y: 0 } }}
                    viewport={{ x: 0, y: 0, k: 1 }}
                    slotId={primaryImage.id}
                    extraTools={slotTools(primaryImage)}
                    onKeep={() => setSelectedSlot(undefined)}
                    onLeave={() => {}}
                />
            ) : null}
            {primaryImage && hasImage ? (
                <button type="button" className="pointer-events-none absolute left-2.5 top-2.5 z-30 flex h-8 items-center gap-1 rounded-lg border px-2 text-[10px] font-medium opacity-0 shadow-[0_6px_18px_rgba(15,23,42,.16)] backdrop-blur-md transition hover:scale-[1.02] group-hover/node:pointer-events-auto group-hover/node:opacity-100" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }} title="下载" onClick={(event) => (event.stopPropagation(), onDownloadBatchImage(primaryImage.id))}>
                    <Download className="size-3" />
                    下载
                </button>
            ) : null}
            {isBatchRoot || primaryImage?.status === "error" ? (
                <div className="absolute right-2.5 top-2.5 z-30 flex items-center gap-1.5">
                    {primaryImage?.status === "error" ? <BatchImageFailureActions onRetry={() => onRetryBatchImage(primaryImage.id)} onDelete={() => onDeleteBatchImage(primaryImage.id)} /> : null}
                    {isBatchRoot ? <button
                        type="button"
                        className="flex h-8 items-center justify-center gap-1.5 rounded-full border px-3 text-xs font-semibold shadow-[0_6px_18px_rgba(28,25,23,.16)] backdrop-blur-md transition hover:scale-[1.02]"
                        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}
                        aria-label={batchExpanded ? "图片组已展开" : "图片组已收起"}
                        onClick={(event) => {
                            event.stopPropagation();
                            onToggleBatch();
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                    >
                        <span className="leading-none">{`${batchCount} ${images.some((image) => image.pack) ? "个结果" : "张"}`}</span>
                        <ChevronRight className={`size-3.5 opacity-80 transition-transform ${batchExpanded ? "rotate-90" : ""}`} />
                    </button> : null}
                </div>
            ) : null}
        </CanvasNodeBatchFrame>
    );
    return <div className="flex h-full w-full items-center justify-center rounded-[inherit]" onDoubleClick={(event) => { if ((hasImage || primaryImage?.pack) && !(event.target as HTMLElement).closest("button")) { event.stopPropagation(); onOpenImage(); } }}>
        {content}
        {node.metadata?.layerSplitSource && node.metadata.status === "loading" && <div className="pointer-events-none absolute inset-0 grid place-items-center rounded-3xl" style={{ background: `color-mix(in srgb, ${theme.node.panel} 65%, transparent)` }}><RefreshCw className="size-8 animate-spin" /></div>}
        {info}
    </div>;
}

function ExpandedImageCard({ node, image, index, scope, selected, tools, onSelect, onView, onSetPrimary, onDuplicate, onRetry, onDelete }: { node: ReadonlyCanvasNode; image: ImageSlot; index: number; scope: ScopeBinding; selected: boolean; tools?: CanvasNodeToolbarItem[]; onSelect: () => void; onView: () => void; onSetPrimary: () => void; onDuplicate: () => void; onRetry: () => void; onDelete: () => void }) {
    const hideImageBackground = useCanvasPreferencesStore(state => state.hideImageBackground);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const resource = readNodeResource(node, "render", scope, image.id);
    const hasImage = resource?.kind === "image";
    const [failedPreview, setFailedPreview] = useState<string>();
    useEffect(() => { if (hasImage) void loadImagePreview(resource.storageKey); }, [hasImage, resource?.storageKey]);
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const count = node.metadata?.images?.length || 0;
    const columns = Math.min(count, 4);
    const rows = Math.ceil(count / columns);
    const rootSlot = (rows - 1) * columns;
    const slot = index >= rootSlot ? index + 1 : index;
    const column = slot % columns;
    const row = Math.floor(slot / columns);
    const x = column * (node.width + 18);
    const y = (row - rows + 1) * (node.height + 18);
    const source = hasImage ? previewUrlFor(resource.storageKey) : undefined;
    const menuActions = [
        ...(hasImage ? [
            { label: "创建副本", icon: Copy, onSelect: onDuplicate, danger: false },
            { label: "设为主图", icon: Star, onSelect: onSetPrimary, danger: false },
        ] : []),
        ...(image.status !== "loading" ? [{ label: "删除这张图片", icon: Trash2, onSelect: onDelete, danger: true }] : []),
    ];

    return (
        <><ContextMenu.Root><ContextMenu.Trigger asChild><div
            className={`absolute z-20 overflow-visible rounded-3xl ${hasImage ? (hideImageBackground ? "" : "border-2") : "border shadow-[0_18px_50px_rgba(28,25,23,.18)]"}`}
            style={{
                    left: x,
                    top: y,
                    width: node.width,
                    height: node.height,
                    background: hasImage && !hideImageBackground ? theme.node.fill : "transparent",
                    borderColor: selected ? selectionColor : theme.node.stroke,
                }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => {
                // Let a right click dismiss any open node menu before opening this one.
                if (event.button !== 2) event.stopPropagation();
            }}
            onContextMenu={(event) => event.stopPropagation()}
            onClick={(event) => { event.stopPropagation(); onSelect(); }}
            onDoubleClick={(event) => {
                if ((!hasImage && !image.pack) || (event.target instanceof Element && event.target.closest("button"))) return;
                event.stopPropagation();
                onView();
            }}
        >
            <CanvasNodeBatchFrame image batchCount={0} expanded={false} packCount={imagePackLayerCount(image.pack)}>
                <div className="relative h-full w-full overflow-hidden rounded-[inherit]" style={{ background: hasImage && !hideImageBackground ? theme.node.fill : "transparent" }}>
                    {source && source !== failedPreview ? <img src={source} alt={node.title} draggable={false} onError={() => setFailedPreview(source)} className="pointer-events-none h-full w-full select-none object-contain" /> : hasImage ? <div className="grid size-full place-items-center" title="双击查看图片"><ImageIcon className="size-6 opacity-40" /></div> : <ImageSlotStatus image={image} />}
                </div>
                {image.pack ? <ImagePackCount image={image} /> : null}
                {image.status === "error" ? <div className="absolute right-3 top-3 z-30"><BatchImageFailureActions onRetry={onRetry} onDelete={onDelete} /></div> : null}
            </CanvasNodeBatchFrame>
            {selected ? <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-40 rounded-[inherit]" style={{ outline: `2px solid ${selectionColor}` }} /> : null}
        </div></ContextMenu.Trigger>
            <ContextMenu.Portal>
                <ContextMenu.Content
                    className={`z-[1200] ${canvasContextMenuPanelClass}`}
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                    onMouseDown={(event) => event.stopPropagation()}
                    onContextMenu={(event) => event.stopPropagation()}
                >
                    <div className="grid min-w-0 grid-cols-1 gap-0.5">
                        {menuActions.map(({ label, icon: Icon, onSelect, danger }) => (
                            <ContextMenu.Item
                                key={label}
                                className={`${canvasMenuActionClass} min-h-9 text-xs font-medium leading-5 outline-none`}
                                style={{ color: danger ? "var(--destructive)" : theme.node.text }}
                                onSelect={onSelect}
                            >
                                <span aria-hidden="true" className={canvasMenuIconClass} style={{ color: danger ? "inherit" : theme.node.muted }}><Icon /></span>
                                {label}
                            </ContextMenu.Item>
                        ))}
                    </div>
                </ContextMenu.Content>
            </ContextMenu.Portal>
        </ContextMenu.Root>
        {selected && hasImage && <CanvasNodeHoverToolbar node={{ id: node.id, type: CanvasNodeType.Image, title: node.title, width: node.width, height: node.height, position: { x, y } }} viewport={{ x: 0, y: 0, k: 1 }} slotId={image.id} extraTools={tools} onKeep={onSelect} onLeave={() => {}} />}
        </>
    );
}

function ImagePackCount({ image }: { image: ImageSlot }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const pack = image.pack!, count = imagePackLayerCount(pack);
    const saved = pack.editor ? count : pack.images.filter((file) => file.status === "success").length;
    const description = `图片包，共 ${count} 张，已保存 ${saved} 张${saved < count ? `，${count - saved} 张尚未保存` : ""}`;
    return <span tabIndex={0} title={description} aria-label={description}
        className="absolute bottom-2.5 left-2.5 z-30 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium outline-offset-2 backdrop-blur-md"
        style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.activeText }}>
        <Layers aria-hidden="true" className="size-3.5" />{count} 张
    </span>;
}

function BatchImageFailureActions({ onRetry, onDelete }: { onRetry: () => void; onDelete: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    return (
        <div className="flex items-center gap-1.5">
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium shadow-sm transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onClick={(event) => (event.stopPropagation(), onRetry())}>
                <RefreshCw className="size-3.5" />
                重试
            </button>
            <button type="button" className="grid size-8 place-items-center rounded-lg border shadow-sm transition hover:scale-[1.02]" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }} onClick={(event) => (event.stopPropagation(), onDelete())} aria-label="删除" title="删除">
                <Trash2 className="size-3.5" />
            </button>
        </div>
    );
}

function ImageSlotStatus({ image }: { image?: ImageSlot }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];

    const failed = image?.status === "error";
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center" style={{ background: theme.node.fill, color: failed ? theme.node.text : theme.node.activeStroke }}>
            {failed ? <span className="text-xs leading-5">{image.errorDetails || "生成失败"}</span> : <div className="size-10 animate-spin rounded-full border-2" style={{ borderColor: theme.node.stroke, borderTopColor: theme.node.activeStroke }} />}
            {!failed ? <span className="text-[10px] tracking-[0.2em]">生成中</span> : null}
        </div>
    );
}

function ImageInfoBar({ node }: { node: ReadonlyCanvasNode }) {
    const width = Math.round(node.metadata?.naturalWidth || node.width);
    const height = Math.round(node.metadata?.naturalHeight || node.height);
    const size = formatBytes(node.metadata?.bytes || 0);
    return (
        <div className="pointer-events-none absolute bottom-3 right-3 z-40 max-w-[calc(100%-24px)]">
            <span className="max-w-full truncate rounded-md bg-black/55 px-2 py-1 text-[11px] font-medium leading-none text-white backdrop-blur-sm">
                {width} x {height}
                {size ? ` · ${size}` : ""}
            </span>
        </div>
    );
}

