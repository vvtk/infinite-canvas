import { useEffect, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import type { PluginCanvasSideTab } from "@infinite-canvas/plugin-sdk";
import { canvasInsertAsset } from "@infinite-canvas/plugin-sdk/builtin";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { FileText, Image as ImageIcon, Music2, Plus, Video } from "lucide-react";
import { toast } from "sonner";
import { ListEmpty } from "@workbench/components/ui/list-empty";
import { assetKindLabels } from "@workbench/constant/labels";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { resolveCanvasAssetDrag, writeCanvasAssetDrag } from "@workbench/lib/canvas/canvas-asset-transfer";
import { getPublicCanvasAssetLibrary, subscribePublicCanvasAssetLibrary, type PublicCanvasAssetItem } from "@workbench/lib/canvas/public-asset-library";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useCloudSession } from "@workbench/services/cloud/runtime";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { SidePanelSearch } from "./search";

export function CanvasPublicAssetsTab({ ctx, view }: ComponentProps<PluginCanvasSideTab["Content"]>) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const cloudSession = useCloudSession();
    const adapter = useSyncExternalStore(subscribePublicCanvasAssetLibrary, getPublicCanvasAssetLibrary);
    const [query, setQuery] = useState("");
    const [page, setPage] = useState(1);
    const [retry, setRetry] = useState(0);
    const [items, setItems] = useState<PublicCanvasAssetItem[]>([]);
    const [hasMore, setHasMore] = useState(false);
    const [loading, setLoading] = useState(Boolean(adapter));
    const [failed, setFailed] = useState(false);
    const [insertingId, setInsertingId] = useState<string>();
    const inserting = useRef(false);
    useEffect(() => {
        setItems([]);
        setHasMore(false);
        setFailed(false);
        setLoading(Boolean(adapter));
        if (!adapter) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, ctx.signal, adapter.signal]);
        void Promise.resolve().then(() => {
            signal.throwIfAborted();
            return adapter.list(query.trim(), page, signal);
        }).then((result) => {
            signal.throwIfAborted();
            setItems(result.items);
            setHasMore(result.hasMore);
        }).catch(() => {
            if (!signal.aborted) setFailed(true);
        }).finally(() => { if (!signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, [adapter, ctx.signal, query, page, retry]);

    const insert = async (id: string) => {
        if (!adapter || inserting.current || ctx.signal.aborted) return;
        const signal = AbortSignal.any([ctx.signal, adapter.signal]);
        const position = view.getCenter();
        inserting.current = true;
        setInsertingId(id);
        const notice = toast.loading("正在保存私人副本…", { className: "workbench-message", duration: Infinity });
        try {
            const asset = await resolveCanvasAssetDrag({ source: "public", id }, signal);
            signal.throwIfAborted();
            await ctx.commands.execute(canvasInsertAsset, { asset, position }, { scope: ctx.scope, signal });
        } catch (cause) {
            if (!signal.aborted) toast.error(getPluginErrorMessage(cause), workbenchMessageOptions.error);
        } finally {
            toast.dismiss(notice);
            inserting.current = false;
            if (!ctx.signal.aborted) setInsertingId(undefined);
        }
    };

    const emptyText = !adapter
        ? cloudSession?.userId === null ? "登录后可查看公共素材" : "公共素材库尚未连接"
        : query.trim() ? "没有找到公共素材" : "暂无公共素材";
    const pageButtonClass = "rounded px-2 py-1 hover:bg-black/5 disabled:opacity-40 dark:hover:bg-white/10";

    return <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center gap-2 px-3 pb-2 pt-1">
            <SidePanelSearch placeholder="搜索公共素材" value={query} disabled={!adapter}
                onChange={(value) => { setQuery(value); setPage(1); }} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {adapter && failed ? <div className="px-1 pt-6 text-center text-xs">
                <p role="alert">读取公共素材失败</p>
                <button type="button" className={`${pageButtonClass} mt-2`} onClick={() => setRetry((value) => value + 1)}>重试</button>
            </div> : adapter && loading ? <p role="status" className="pt-6 text-center text-xs opacity-60">正在读取素材…</p>
                : !adapter || !items.length ? <ListEmpty text={emptyText} className="pt-16" />
                : <div className="grid grid-cols-2 gap-2 px-1 pb-2 pt-1">{items.map((item) => <PublicAssetCard
                    key={item.id} item={item} signal={adapter.signal} insertingId={insertingId}
                    onInsert={() => void insert(item.id)} />)}</div>}
        </div>
        {adapter && (page > 1 || hasMore) ? <div className="flex shrink-0 items-center justify-between border-t px-3 py-1.5 text-xs" style={{ borderColor: theme.node.stroke }}>
            <button type="button" className={pageButtonClass} disabled={page === 1 || loading} onClick={() => setPage((value) => value - 1)}>上一页</button>
            <span className="opacity-60">第 {page} 页</span>
            <button type="button" className={pageButtonClass} disabled={!hasMore || loading} onClick={() => setPage((value) => value + 1)}>下一页</button>
        </div> : null}
    </div>;
}

const assetIcons = { image: ImageIcon, video: Video, audio: Music2, text: FileText };

function PublicAssetCard({ item, signal, insertingId, onInsert }: {
    item: PublicCanvasAssetItem; signal: AbortSignal; insertingId?: string; onInsert: () => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [failedCover, setFailedCover] = useState<string>();
    const cover = item.coverUrl;
    const Icon = assetIcons[item.kind];
    return <article draggable onDragStart={(event) => {
        if (signal.aborted) { event.preventDefault(); return; }
        writeCanvasAssetDrag(event.dataTransfer, { source: "public", id: item.id });
    }} className="group min-w-0 overflow-hidden rounded-xl border transition duration-200 hover:-translate-y-0.5 hover:shadow-lg"
        style={{ borderColor: theme.node.stroke, background: theme.node.panel, color: theme.node.text }}>
        <div className="relative aspect-square overflow-hidden">
            {cover && cover !== failedCover ? <img src={cover} alt="" loading="lazy" draggable={false} onError={() => setFailedCover(cover)}
                className="size-full object-cover transition duration-300 group-hover:scale-[1.04]" />
                : <div className="grid size-full place-content-center justify-items-center gap-1 text-[11px] opacity-60">
                    <Icon aria-hidden className="size-6" />
                    <span>{assetKindLabels[item.kind]}</span>
                </div>}
            <button type="button" disabled={Boolean(insertingId)} onClick={onInsert}
                aria-label={`将「${item.title}」插入画布`} aria-busy={insertingId === item.id} title="插入画布并保存私人副本"
                className="absolute bottom-2 right-2 grid size-8 place-items-center rounded-full border opacity-0 shadow-sm transition-opacity hover:brightness-110 focus-visible:outline-2 focus-visible:-outline-offset-2 group-hover:opacity-100 group-focus-within:opacity-100 aria-busy:opacity-100 [@media(any-pointer:coarse)]:opacity-100"
                style={{ background: theme.toolbar.panel, borderColor: theme.node.stroke }}>
                <Plus aria-hidden className="size-4" />
            </button>
        </div>
        <div className="space-y-0.5 px-2 py-1.5">
            <p className="truncate text-xs font-semibold" title={item.title}>{item.title}</p>
            {item.description ? <p className="truncate text-[11px] opacity-70" title={item.description}>{item.description}</p> : null}
        </div>
    </article>;
}
