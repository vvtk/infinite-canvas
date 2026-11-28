import { useEffect, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import type { PluginCanvasSideTab } from "@infinite-canvas/plugin-sdk";
import { canvasInsertAsset } from "@infinite-canvas/plugin-sdk/builtin";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { toast } from "sonner";
import { assetKindLabels } from "@workbench/constant/labels";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { resolveCanvasAssetDrag, writeCanvasAssetDrag } from "@workbench/lib/canvas/canvas-asset-transfer";
import { getPublicCanvasAssetLibrary, subscribePublicCanvasAssetLibrary, type PublicCanvasAssetItem } from "@workbench/lib/canvas/public-asset-library";
import { SidePanelSearch } from "./search";

export function CanvasPublicAssetsTab({ ctx, view }: ComponentProps<PluginCanvasSideTab["Content"]>) {
    const adapter = useSyncExternalStore(subscribePublicCanvasAssetLibrary, getPublicCanvasAssetLibrary);
    const [query, setQuery] = useState("");
    const [page, setPage] = useState(1);
    const [retry, setRetry] = useState(0);
    const [items, setItems] = useState<PublicCanvasAssetItem[]>([]);
    const [hasMore, setHasMore] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [insertingId, setInsertingId] = useState<string>();
    const inserting = useRef(false);
    useEffect(() => {
        setItems([]);
        setHasMore(false);
        setError("");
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
        }).catch((cause) => {
            if (!signal.aborted) setError(getPluginErrorMessage(cause));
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

    return <div className="flex h-full flex-col gap-2 p-3">
        <SidePanelSearch placeholder="搜索公共素材" value={query} onChange={(value) => { setQuery(value); setPage(1); }} />
        <p className="text-xs opacity-60">拖入当前画布或点击插入，将先保存独立私人副本。</p>
        <div className="min-h-0 flex-1 overflow-y-auto">
            {!adapter ? <p className="text-xs opacity-60">公共素材库尚未连接</p> : error ? <div role="alert" className="text-xs">
                {error}<button type="button" className="ml-2 rounded px-2 py-1 hover:bg-black/5 dark:hover:bg-white/10" onClick={() => setRetry((value) => value + 1)}>重试</button>
            </div> : loading ? <p role="status" className="text-xs opacity-60">正在读取素材…</p> : !items.length ? <p className="text-xs opacity-60">没有找到素材</p> : items.map((item) => <article key={item.id} draggable onDragStart={(event) => {
                if (adapter.signal.aborted) { event.preventDefault(); return; }
                writeCanvasAssetDrag(event.dataTransfer, { source: "public", id: item.id });
            }} className="mb-2 rounded border border-current/10 p-2">
                {item.coverUrl ? <img src={item.coverUrl} alt="" draggable={false} className="mb-2 max-h-32 w-full rounded object-contain" /> : null}
                <p className="text-sm font-medium">{item.title}</p>
                <p className="text-xs opacity-60">{assetKindLabels[item.kind]}</p>
                {item.description ? <p className="line-clamp-3 text-xs opacity-60">{item.description}</p> : null}
                <button type="button" disabled={Boolean(insertingId)} onClick={() => void insert(item.id)} className="mt-1 rounded px-2 py-1 text-xs hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10">{insertingId === item.id ? "正在准备…" : "插入画布"}</button>
            </article>)}
        </div>
        {adapter ? <div className="flex items-center justify-between text-xs">
            <button type="button" disabled={page === 1 || loading} onClick={() => setPage((value) => value - 1)}>上一页</button>
            <span>第 {page} 页</span>
            <button type="button" disabled={!hasMore || loading} onClick={() => setPage((value) => value + 1)}>下一页</button>
        </div> : null}
    </div>;
}
