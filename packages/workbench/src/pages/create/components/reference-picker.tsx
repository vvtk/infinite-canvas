import { useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Check, Search, Upload, ZoomIn } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { useGroupedImagePreview } from "@workbench/hooks/use-grouped-image-preview";
import { allAssetsFolderId, assetFolderId, folderDescendantIds, folderPath } from "@workbench/lib/asset-folders";
import { projectAssets } from "@workbench/services/projects/assets";
import { useAssetStore } from "@workbench/stores/use-asset-store";
import { ownerOf, useCreativeProjects } from "@workbench/stores/use-creative-project-store";
import type { ReferenceImage } from "@workbench/types/image";
import { assetReference, referenceSource, type CreateAgentImage } from "../create-agent-images";
import { useReferenceUploads } from "../use-reference-uploads";
import { ReferenceOrder } from "./reference-order";
import { ReferenceThumbnail } from "./reference-thumbnail";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";

const sources = { session: "当前会话", project: "项目资产", library: "全部资产" } as const;
type Source = keyof typeof sources;

export function ReferencePicker({ images, initial, frames, maxImages, confirm }: {
    images: CreateAgentImage[];
    initial: ReferenceImage[];
    frames: boolean;
    maxImages?: number;
    confirm: (next: ReferenceImage[]) => void;
}) {
    const [params] = useSearchParams();
    const project = useCreativeProjects(state => ownerOf(`session:${params.get("session")}`, state));
    const members = useCreativeProjects(state => state.members);
    const library = useAssetStore(state => state.assets);
    const folders = useAssetStore(state => state.folders);
    const hydrated = useAssetStore(state => state.hydrated);
    const error = useAssetStore(state => state.loadError);
    const [source, setSource] = useState<Source>(images.length ? "session" : project ? "project" : "library");
    const [folder, setFolder] = useState(allAssetsFolderId);
    const [search, setSearch] = useState("");
    const [selected, displaySelected] = useState(initial);
    const selection = useRef(selected);
    const limit = useRef(maxImages);
    limit.current = maxImages;
    const fits = (count: number) => limit.current === undefined || count <= limit.current;
    const warnLimit = () => toast.warning(`此调用脚本最多支持 ${limit.current} 张参考图，请先移除多余图片。`, workbenchMessageOptions.warning);
    const setSelected = (next: ReferenceImage[]) => { selection.current = next; displaySelected(next); };
    const { preview, open } = useGroupedImagePreview();
    const input = useRef<HTMLInputElement>(null);
    const { stage, save, busy, uploads } = useReferenceUploads();
    const zoom = (ref: ReferenceImage) => {
        const upload = uploads.get(ref.id);
        open([{ id: ref.id, storageKey: ref.storageKey, url: ref.url || ref.dataUrl, alt: ref.name, read: upload ? async () => upload.file : undefined }]);
    };
    const switchSource = (key: Source) => { setSource(key); setFolder(allAssetsFolderId); setSearch(""); };
    const assets = useMemo(() => {
        if (source === "session") return [];
        const scoped = source === "project" ? (project ? projectAssets(project, folders, library, members) : []) : library;
        return scoped.filter(asset => asset.kind === "image");
    }, [source, project, folders, library, members]);
    const options = useMemo(() => {
        const paths = new Map<string, string>();
        for (const id of new Set(assets.map(asset => assetFolderId(asset, folders)))) {
            const parts: string[] = [];
            for (const parent of folderPath(folders, id)) {
                parts.push(parent.name);
                paths.set(parent.id, parts.join(" / "));
            }
        }
        return [...paths].sort((a, b) => a[1].localeCompare(b[1], "zh-CN"));
    }, [assets, folders]);
    const visible = useMemo(() => {
        const ids = folder === allAssetsFolderId ? null : folderDescendantIds(folders, folder).add(folder);
        const entries = source === "session" ? [
            ...Array.from(uploads.values(), ({ reference }) => ({ reference, batch: "待上传" })),
            ...images,
        ]
            : assets.filter(asset => !ids || ids.has(assetFolderId(asset, folders))).map(asset => ({ reference: assetReference(asset), batch: undefined }));
        const keyword = search.trim().toLowerCase();
        const seen = new Set<string>();
        return entries.filter(({ reference, batch }) => {
            const key = referenceSource(reference) || reference.id;
            if (seen.has(key) || !`${reference.name} ${batch ?? ""}`.toLowerCase().includes(keyword)) return false;
            seen.add(key);
            return true;
        });
    }, [assets, folder, folders, images, search, source, uploads]);
    const positions = new Map(selected.map((ref, index) => [referenceSource(ref), index]));
    const empty = source === "session" ? "当前会话还没有图片" : error || (!hydrated ? "正在读取资产…" : "此处暂无图片");
    return <DialogContent className="flex h-[80dvh] min-h-0 flex-col gap-3 overflow-hidden rounded-2xl p-4 sm:max-w-[900px] sm:p-6"
        aria-busy={Boolean(busy)} inert={Boolean(busy)} onInteractOutside={event => { if (busy) event.preventDefault(); }}
        onEscapeKeyDown={event => { if (preview || busy) event.preventDefault(); }}>
        <DialogTitle>选择参考图</DialogTitle>
        <DialogDescription className="sr-only">跨来源多选图片，按照下方顺序加入生成卡片。</DialogDescription>
        <div className="flex flex-wrap items-center gap-1 border-b pb-2">
            {(Object.keys(sources) as Source[]).map(key => key === "project" && !project ? null :
                <Button key={key} variant={key === source ? "secondary" : "ghost"} size="sm" aria-pressed={key === source}
                    onClick={() => switchSource(key)}>{sources[key]}</Button>)}
            <input hidden ref={input} type="file" accept="image/*" multiple onChange={event => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                if (!fits(selection.current.length + files.length)) { warnLimit(); return; }
                void stage(files, refs => {
                    switchSource("session");
                    const unique = new Map(selection.current.map(ref => [referenceSource(ref), ref]));
                    for (const ref of refs) if (!unique.has(referenceSource(ref))) unique.set(referenceSource(ref), ref);
                    if (!fits(unique.size)) { warnLimit(); return; }
                    setSelected([...unique.values()]);
                });
            }} />
            <Button className="ml-auto" size="sm" variant="outline" title="本地上传" aria-label="本地上传" onClick={() => input.current?.click()}>
                <Upload /><span className="hidden sm:inline">本地上传</span>
            </Button>
        </div>
        <div className="flex items-center gap-2">
            <label className="relative min-w-0 flex-1"><Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input className="pl-8" aria-label="搜索图片名称" placeholder="搜索图片名称…" value={search} onChange={e => setSearch(e.target.value)} />
            </label>
            {source !== "session" && <Select value={folder} onValueChange={setFolder}>
                <SelectTrigger aria-label="按文件夹筛选" className="max-w-[45%] sm:w-52"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value={allAssetsFolderId}>全部文件夹</SelectItem>
                    {options.map(([id, label]) => <SelectItem key={id} value={id}>{label}</SelectItem>)}
                </SelectContent>
            </Select>}
        </div>
        <div key={source + folder} className="thin-scrollbar min-h-0 flex-1 overflow-y-auto p-1">
            {!visible.length && <p role="status" className="grid h-full place-items-center text-sm text-muted-foreground">{search.trim() ? "未找到图片" : empty}</p>}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                {visible.map(({ reference, batch }) => {
                    const index = positions.get(referenceSource(reference));
                    const title = batch ? `${batch} · ${reference.name}` : reference.name;
                    return <div key={reference.id} className="group relative min-w-0">
                        <button type="button" className="block w-full cursor-pointer rounded-lg text-left outline-offset-2" title={title}
                            aria-label={title} aria-pressed={index !== undefined} disabled={!referenceSource(reference)}
                            onClick={() => {
                                if (index === undefined && !fits(selected.length + 1)) { warnLimit(); return; }
                                setSelected(index === undefined ? [...selected, reference] : selected.filter((_, i) => i !== index));
                            }}>
                            <span className={`relative block aspect-[4/3] overflow-hidden rounded-lg bg-muted ${index === undefined ? "" : "ring-2 ring-primary"}`}>
                                <ReferenceThumbnail reference={reference} />
                                {index !== undefined && <span className="absolute top-2 left-2 flex items-center gap-1 rounded-full bg-primary px-2 py-1 text-xs text-primary-foreground"><Check className="size-3" />{index + 1}</span>}
                            </span>
                            <span className="mt-1.5 block truncate text-xs">{title}</span>
                        </button>
                        <Button variant="secondary" size="icon-sm" className="absolute top-2 right-2 any-pointer-fine:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                            aria-label={`放大 ${title}`} onClick={() => zoom(reference)}><ZoomIn /></Button>
                    </div>;
                })}
            </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            <span className="text-sm text-muted-foreground">已选择 {selected.length}{maxImages === undefined ? "" : `/${maxImages}`} 张</span>
            {selected.length > 0 && <div className="order-last w-full sm:order-none sm:w-auto sm:min-w-0 sm:flex-1"><ReferenceOrder strip frames={frames} onPreview={zoom} references={selected} onChange={setSelected} /></div>}
            <DialogClose asChild><Button className="ml-auto" variant="ghost">取消</Button></DialogClose>
            <Button disabled={Boolean(busy) || !fits(selected.length)} onClick={() => void save(selected, project, next => {
                if (!fits(next.length)) { warnLimit(); return; }
                confirm(next);
            })}>{busy || "确认添加"}</Button>
        </div>
        {preview && <Dialog open onOpenChange={value => { if (!value) preview.close(); }}>
            <DialogContent className="sm:max-w-[90vw]"><DialogTitle className="truncate pr-8">{preview.items[0].alt}</DialogTitle>
                <DialogDescription className="sr-only">放大查看参考图</DialogDescription>
                {preview.items[0].src ? <img alt={preview.items[0].alt} src={preview.items[0].src} className="h-[72dvh] w-full object-contain" /> : <p>正在读取图片…</p>}
            </DialogContent>
        </Dialog>}
    </DialogContent>;
}
