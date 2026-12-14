import { AssetCover } from "@workbench/components/asset-cover";
import { useCreativeProjects, ownerOf } from "@workbench/stores/use-creative-project-store";
import { linkExisting, projectAssets } from "@workbench/services/projects/assets";
import { writeCanvasAssetDrag } from "@workbench/lib/canvas/canvas-asset-transfer";
import { useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { ListEmpty } from "@workbench/components/ui/list-empty";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { SidePanelSearch } from "./search";
import { AssetPickerModal } from "../asset-picker-modal";
import { Folder, Maximize2, Plus, Trash2 } from "lucide-react";
import type { CanvasAssetInput, PluginCanvasSideTab } from "@infinite-canvas/plugin-sdk";
import { canvasInsertAsset } from "@infinite-canvas/plugin-sdk/builtin";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { assetKindLabels } from "@workbench/constant/labels";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { toCanvasAssetInput } from "@workbench/lib/asset-utils";
import { runPluginCallback } from "@workbench/lib/plugins/runtime";
import { assetAccept, uploadAssetFile } from "@workbench/services/asset-upload";
import { useAssetStore, flushAssetWrites, type Asset } from "@workbench/stores/use-asset-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { allAssetsFolderId, assetFolderId, assetFolderTreeCounts, defaultAssetFolder, folderChildren, folderPath } from "@workbench/lib/asset-folders";
import { defaultAssetFolderId } from "@infinite-canvas/shared/sync-records";

export function CanvasAssetsTab({ ctx, view }: ComponentProps<PluginCanvasSideTab["Content"]>) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const library = useAssetStore((state) => state.assets);
    const folders = useAssetStore((state) => state.folders);
    const project = useCreativeProjects(s => ownerOf(`canvas:${ctx.scope.projectId}`, s));
    const members = useCreativeProjects(s => s.members);
    const [global, setGlobal] = useState(false);
    const scoped = project && !global;
    const assets = useMemo(() => project && !global ? projectAssets(project, folders, library, members) : library, [project, global, folders, library, members]);
    const removeAsset = useAssetStore((state) => state.removeAsset);
    const [kind, setKind] = useState("");
    const [keyword, setKeyword] = useState("");
    const [folderId, setFolderId] = useState(allAssetsFolderId);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [uploading, setUploading] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const query = keyword.trim().toLowerCase();
    const counts = useMemo(() => assetFolderTreeCounts(assets, folders), [assets, folders]);
    const breadcrumb = useMemo(() => folderId === allAssetsFolderId ? [] : folderPath(folders, folderId), [folderId, folders]);
    useEffect(() => {
        if (folderId !== allAssetsFolderId && folderId !== defaultAssetFolderId && !folders.some((folder) => folder.id === folderId)) setFolderId(allAssetsFolderId);
    }, [folderId, folders]);
    const currentFolders = useMemo(() => {
        if (scoped || kind) return [];
        const roots = folderId === allAssetsFolderId
            ? [defaultAssetFolder, ...folderChildren(folders, null)].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
            : folderChildren(folders, folderId);
        return query ? roots.filter((folder) => folder.name.toLowerCase().includes(query)) : roots;
    }, [folders, folderId, query, scoped, kind]);
    const filtered = useMemo(() => {
        const source = folderId === allAssetsFolderId
            ? (query || scoped || kind ? assets : [])
            : assets.filter((asset) => assetFolderId(asset, folders) === folderId);
        return source.filter(asset => (!kind || kind === asset.kind) && (!query || asset.title.toLowerCase().includes(query)));
    }, [assets, folders, folderId, query, scoped, kind]);
    const openFolder = (id: string) => {
        setFolderId(id);
        setKeyword("");
    };
    const handleFiles = async (fileList: FileList | null) => {
        const files = Array.from(fileList || []);
        if (!files.length || ctx.signal.aborted) return;
        setUploading(true);
        const notice = toast.loading("正在添加资产…", { className: "workbench-message", duration: Infinity });
        try {
            const added = await runPluginCallback(ctx, "builtin:assets", "upload", async () => {
                let count = 0;
                for (const file of files) {
                    ctx.signal.throwIfAborted();
                    const id = await uploadAssetFile(file, { title: file.name, folderId: project?.defaultFolder ?? (folderId === allAssetsFolderId ? undefined : folderId) }, ctx.signal);
                    if (!id) continue;
                    if (project) await linkExisting(project, id);
                    count += 1;
                }
                return count;
            });
            if (ctx.signal.aborted) return;
            if (added) toast.success(`已添加 ${added} 个资产`, workbenchMessageOptions.success);
            else toast.warning("支持图片、视频、音频、DXF、SKP、GLB 和 PSD 文件", workbenchMessageOptions.warning);
        } catch (error) {
            if (!ctx.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
        } finally {
            toast.dismiss(notice);
            if (!ctx.signal.aborted) {
                setUploading(false);
                if (fileInputRef.current) fileInputRef.current.value = "";
            }
        }
    };
    const insert = async (asset: CanvasAssetInput, signal: AbortSignal) => {
        await ctx.commands.execute(canvasInsertAsset, { asset, position: view.getCenter() }, { scope: ctx.scope, signal });
    };
    const insertAsset = async (asset: Asset) => {
        if (ctx.signal.aborted) return;
        try { await insert(toCanvasAssetInput(asset), ctx.signal); }
        catch (error) { if (!ctx.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); }
    };

    return <div className="flex h-full flex-col"
        onDragOver={event => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.stopPropagation(); } }}
        onDrop={event => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            event.stopPropagation();
            if (!uploading) void handleFiles(event.dataTransfer.files);
        }}>
        {project && <div className="flex gap-2 px-3 pb-2 text-xs">{[false, true].map(value => <button key={String(value)} aria-pressed={global === value} style={{ color: theme.node.text, background: global === value ? theme.toolbar.activeBg : undefined }} className="rounded-md px-2 py-1" onClick={() => { setGlobal(value); openFolder(allAssetsFolderId); }}>{value ? "全部资产" : "项目资产"}</button>)}</div>}
        <div className="flex items-center gap-2 px-3 pb-2 pt-1">
            <Select value={kind || "all"} onValueChange={value => setKind(value === "all" ? "" : value)}>
                <SelectTrigger aria-label="资产类型" className="h-6 max-w-24 gap-1 border-0 bg-transparent px-1 text-xs shadow-none" style={{ color: theme.node.text }}><SelectValue /></SelectTrigger>
                <SelectContent>
                    <SelectItem value="all">全部</SelectItem>
                    {Object.entries(assetKindLabels).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                </SelectContent>
            </Select>
            <SidePanelSearch placeholder="搜索资产" value={keyword} onChange={setKeyword} />
            <button type="button" disabled={uploading} onClick={() => { if (!ctx.signal.aborted) fileInputRef.current?.click(); }} className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold transition hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/10" style={{ color: theme.node.text }}><Plus className="size-3.5" />添加</button>
            <button type="button" title="选择资产" aria-label="选择资产" onClick={() => setPickerOpen(true)} className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-black/5 dark:hover:bg-white/10"><Maximize2 className="size-3.5" /></button>
            <input ref={fileInputRef} type="file" accept={assetAccept} multiple className="hidden" onChange={(event) => void handleFiles(event.target.files)} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {folderId !== allAssetsFolderId ? <div className="flex flex-wrap items-center gap-1 px-1.5 pb-1 pt-0.5 text-[11px] opacity-70">
                <button type="button" className="transition hover:opacity-100" onClick={() => openFolder(allAssetsFolderId)}>全部资产</button>
                {breadcrumb.map((folder) => <span key={folder.id} className="flex min-w-0 items-center gap-1">
                    <span aria-hidden className="opacity-40">/</span>
                    <button type="button" aria-current={folder.id === folderId ? "page" : undefined} className="max-w-28 truncate transition hover:opacity-100" onClick={() => openFolder(folder.id)}>{folder.name}</button>
                </span>)}
            </div> : null}
            {currentFolders.length ? <div className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2 px-1 pb-2 pt-1">{currentFolders.map((folder) => <button key={folder.id} type="button" onClick={() => openFolder(folder.id)} className="relative flex min-h-[84px] flex-col items-center justify-center gap-1.5 rounded-xl border p-2 text-center transition hover:-translate-y-0.5 hover:shadow-lg" style={{ borderColor: theme.node.stroke, background: theme.node.panel, color: theme.node.text }}>
                <span className="absolute right-2 top-1.5 text-[11px] opacity-50">{counts.get(folder.id) ?? 0} 项</span><Folder className="size-5 opacity-60" /><span className="w-full truncate text-xs font-semibold">{folder.name}</span>
            </button>)}</div> : null}
            {filtered.length ? <div className="grid grid-cols-2 gap-2 px-1 pb-2 pt-1">{filtered.map((asset) => <AssetCard key={asset.id} asset={asset} onInsert={() => void insertAsset(asset)} onRemove={() => { void (async () => {
                if (ctx.signal.aborted) return;
                try {
                    removeAsset(asset.id);
                    await flushAssetWrites();
                    if (!ctx.signal.aborted) toast.success("资产已移除", workbenchMessageOptions.success);
                } catch (error) {
                    if (!ctx.signal.aborted) toast.error(error instanceof Error ? error.message : "移除失败", workbenchMessageOptions.error);
                }
            })(); }} />)}</div> : null}
            {!currentFolders.length && !filtered.length ? <ListEmpty text={query ? "没有找到资产" : folderId === allAssetsFolderId ? "暂无资产" : "这个文件夹没有资产"} className="pt-16" /> : null}
        </div>
        {pickerOpen && <AssetPickerModal parentSignal={ctx.signal} open onInsert={insert} onClose={() => setPickerOpen(false)} />}
    </div>;
}

function AssetCard({ asset, onInsert, onRemove }: { asset: Asset; onInsert: () => void; onRemove: () => void }) {
    const [confirming, setConfirming] = useState(false);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return <div title={asset.title} draggable onDragStart={(event) => writeCanvasAssetDrag(event.dataTransfer, { source: "mine", id: asset.id })} className="group relative aspect-square overflow-hidden rounded-xl border transition duration-200 hover:-translate-y-0.5 hover:shadow-lg" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
        <AssetCover asset={asset} compact />
        {"format" in asset.data && <div className="absolute inset-x-0 bottom-0 truncate px-2 py-1 text-xs" style={{ color: theme.node.text, background: theme.node.panel }}>{asset.title}</div>}
        <div className="absolute inset-0 flex items-center justify-center gap-2.5 opacity-0 transition duration-200 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
            <button type="button" onClick={onInsert} className="grid size-8 cursor-pointer place-items-center rounded-full bg-popover text-popover-foreground shadow-sm after:absolute after:inset-0 hover:bg-accent" aria-label={`插入画布 ${asset.title}`}><Plus className="size-4" /></button>
            <Popover open={confirming} onOpenChange={setConfirming}>
                <PopoverTrigger asChild>
                    <button type="button" className="relative grid size-8 place-items-center rounded-full bg-popover text-popover-foreground shadow-sm hover:text-destructive" aria-label="移除资产"><Trash2 className="size-4" /></button>
                </PopoverTrigger>
                <PopoverContent side="top" role="alertdialog" aria-label="移除该资产？" data-canvas-shortcuts-ignore className="workbench-dialog generation-workspace-controls z-[1000] w-auto p-3" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}>
                    <p className="font-semibold">移除该资产？</p>
                    <div className="mt-2 flex justify-end gap-2">
                        <Button variant="outline" size="xs" onClick={() => setConfirming(false)}>取消</Button>
                        <Button variant="destructive" size="xs" onClick={() => { onRemove(); setConfirming(false); }}>移除</Button>
                    </div>
                </PopoverContent>
            </Popover>
        </div>
    </div>;
}
