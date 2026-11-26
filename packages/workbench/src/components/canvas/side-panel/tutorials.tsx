import { useEffect, useState, useSyncExternalStore, type ComponentProps } from "react";
import type { PluginCanvasSideTab } from "@infinite-canvas/plugin-sdk";
import { canvasApply } from "@infinite-canvas/plugin-sdk/builtin";
import { toast } from "sonner";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { getCanvasTutorialLibrary, subscribeCanvasTutorialLibrary, prepareCanvasTutorialInsert, type CanvasTutorialItem } from "@workbench/lib/canvas/tutorial-library";
import { WORKFLOW_DRAG_TYPE } from "@workbench/lib/canvas/tutorial-workflow";
import { SidePanelSearch } from "./search";

export function CanvasTutorialsTab({ ctx, view }: ComponentProps<PluginCanvasSideTab["Content"]>) {
    const adapter = useSyncExternalStore(subscribeCanvasTutorialLibrary, getCanvasTutorialLibrary);
    const [query, setQuery] = useState("");
    const [page, setPage] = useState(1);
    const [items, setItems] = useState<CanvasTutorialItem[]>([]);
    const [hasMore, setHasMore] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [retry, setRetry] = useState(0);
    const [inserting, setInserting] = useState(false);
    useEffect(() => {
        setItems([]);
        setHasMore(false);
        setError("");
        if (!adapter) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, ctx.signal, adapter.signal]);
        setLoading(true);
        void adapter.list(query.trim(), page, signal).then((result) => {
            signal.throwIfAborted();
            setItems(result.items);
            setHasMore(result.hasMore);
        }).catch((cause) => {
            if (!signal.aborted) setError(getPluginErrorMessage(cause));
        }).finally(() => { if (!signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, [adapter, query, page, retry, ctx.signal]);
    const insert = async (id: string) => {
        if (inserting || ctx.signal.aborted) return;
        setInserting(true);
        try {
            const prepared = await prepareCanvasTutorialInsert(id, view.getCenter(), ctx.signal);
            await ctx.commands.execute(canvasApply, prepared.transaction, { scope: ctx.scope, signal: prepared.signal });
        } catch (cause) {
            if (!ctx.signal.aborted) toast.error(getPluginErrorMessage(cause));
        } finally { if (!ctx.signal.aborted) setInserting(false); }
    };
    return <div className="flex h-full flex-col gap-2 p-3">
        <SidePanelSearch placeholder="搜索公共教程" value={query} onChange={(value) => { setQuery(value); setPage(1); }} />
        <p className="text-xs opacity-60">拖入当前画布，或点击插入；教程素材会保存为私人原件。</p>
        <div className="min-h-0 flex-1 overflow-y-auto">
            {!adapter ? <p className="text-xs opacity-60">公共教程库尚未连接</p> : error ? <div role="alert" className="text-xs">{error}<button type="button" className="ml-2 hover:underline" onClick={() => setRetry((value) => value + 1)}>重试</button></div> : loading ? <p role="status" className="text-xs opacity-60">正在读取教程…</p> : !items.length ? <p className="text-xs opacity-60">没有找到教程</p> : items.map((item) => <article key={item.id} draggable onDragStart={(event) => {
                event.dataTransfer.setData(WORKFLOW_DRAG_TYPE, item.id);
                event.dataTransfer.effectAllowed = "copy";
            }} className="mb-2 rounded border border-current/10 p-2">
                <p className="text-sm font-medium">{item.title}</p>
                {item.description ? <p className="line-clamp-3 text-xs opacity-60">{item.description}</p> : null}
                <button type="button" disabled={inserting} onClick={() => void insert(item.id)} className="mt-1 rounded px-2 py-1 text-xs hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10">{inserting ? "正在准备…" : "插入画布"}</button>
            </article>)}
        </div>
        {adapter ? <div className="flex items-center justify-between text-xs">
            <button type="button" disabled={page === 1 || loading} onClick={() => setPage((value) => value - 1)}>上一页</button>
            <span>第 {page} 页</span>
            <button type="button" disabled={!hasMore || loading} onClick={() => setPage((value) => value + 1)}>下一页</button>
        </div> : null}
    </div>;
}
