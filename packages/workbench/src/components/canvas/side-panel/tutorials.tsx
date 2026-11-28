import { useEffect, useState, useSyncExternalStore, type ComponentProps } from "react";
import { BookOpen, LoaderCircle, Plus, Workflow } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Streamdown } from "streamdown";
import type { PluginCanvasSideTab } from "@infinite-canvas/plugin-sdk";
import { canvasApply } from "@infinite-canvas/plugin-sdk/builtin";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { toast } from "sonner";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@workbench/components/ui/sheet";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { getCanvasTutorialLibrary, subscribeCanvasTutorialLibrary, prepareCanvasTutorialInsert, type CanvasTutorialItem, type CanvasTutorialLibrary } from "@workbench/lib/canvas/tutorial-library";
import { WORKFLOW_DRAG_TYPE } from "@workbench/lib/canvas/tutorial-workflow";
import { workflowGraphError, type WorkflowDocument } from "@workbench/services/cloud/tutorial-workflow-types";
import { useThemeStore } from "@workbench/stores/use-theme-store";

type TutorialTabProps = ComponentProps<PluginCanvasSideTab["Content"]>;
type State<T> = { value?: T; error?: string };

export function CanvasTutorialsTab(props: TutorialTabProps) {
    const adapter = useSyncExternalStore(subscribeCanvasTutorialLibrary, getCanvasTutorialLibrary);
    return adapter ? <TutorialsList {...props} adapter={adapter} /> : <div className="px-3 py-2 text-xs opacity-60">公共教程库尚未连接</div>;
}

function TutorialsList({ adapter, ctx, view }: TutorialTabProps & { adapter: CanvasTutorialLibrary }) {
    const navigate = useNavigate();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [page, setPage] = useState(1);
    const [total, setTotal] = useState(0);
    const [result, setResult] = useState<State<CanvasTutorialItem[]>>({});
    const [retry, setRetry] = useState(0);
    const [selected, setSelected] = useState<CanvasTutorialItem | null>(null);
    const [inserting, setInserting] = useState(false);
    const loading = !result.value && !result.error;

    useEffect(() => {
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, ctx.signal, adapter.signal]);
        setResult({});
        void adapter.list(page, signal).then(({ items, total }) => {
            if (signal.aborted) return;
            setTotal(total);
            const lastPage = Math.max(1, Math.ceil(total / 20));
            if (page > lastPage) setPage(lastPage);
            else setResult({ value: items });
        }).catch((cause) => {
            if (!signal.aborted) setResult({ error: getPluginErrorMessage(cause) || "公共教程加载失败" });
        });
        return () => controller.abort();
    }, [adapter, page, retry, ctx.signal]);

    async function insert(id: string) {
        if (inserting || ctx.signal.aborted || adapter.signal.aborted) return;
        setInserting(true);
        const notice = toast.loading("正在插入教程流程…");
        try {
            const prepared = await prepareCanvasTutorialInsert(id, view.getCenter(), ctx.signal);
            await ctx.commands.execute(canvasApply, prepared.transaction, { scope: ctx.scope, signal: prepared.signal });
            toast.success("流程已插入，可编辑后手动生成");
        } catch (cause) {
            if (!ctx.signal.aborted && !adapter.signal.aborted) toast.error(getPluginErrorMessage(cause));
        } finally {
            toast.dismiss(notice);
            if (!ctx.signal.aborted) setInserting(false);
        }
    }

    function open(item: CanvasTutorialItem) {
        if (item.format !== "link") {
            setSelected(item);
            return;
        }
        try {
            if (!item.href.trim()) throw new Error();
            const url = new URL(item.href, window.location.origin);
            if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error();
            if (url.origin === window.location.origin) void navigate(`${url.pathname}${url.search}${url.hash}`);
            else window.open(url.href, "_blank", "noopener,noreferrer");
        } catch {
            toast.error("教程链接无效");
        }
    }

    return <div className="flex h-full flex-col">
        <div className="px-3 py-2 text-xs opacity-60">教程中心</div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {loading ? <Loading label="正在读取教程…" /> : null}
            {result.error ? <LoadError message={result.error} retry={() => setRetry((value) => value + 1)} /> : null}
            {result.value?.length === 0 ? <p className="px-2 py-4 text-center text-sm opacity-60">暂无公开教程</p> : null}
            {result.value?.map((item) => {
                const Icon = item.format === "workflow" ? Workflow : BookOpen;
                const subtitle = item.format === "workflow" ? `${item.nodeCount} 个节点` : item.category || item.description;
                return <div key={item.id} draggable={item.format === "workflow"} onDragStart={item.format === "workflow" ? (event) => {
                    event.dataTransfer.setData(WORKFLOW_DRAG_TYPE, item.id);
                    event.dataTransfer.effectAllowed = "copy";
                } : undefined} className="flex items-center gap-1 rounded-lg transition hover:bg-black/5 dark:hover:bg-white/10">
                    <button type="button" onClick={() => open(item)} title={item.format === "workflow" ? "查看节点流程，可拖入画布" : undefined} className="flex min-w-0 flex-1 items-center gap-3 px-2 py-3 text-left">
                        <Icon className="size-5 shrink-0" style={{ color: theme.toolbar.activeText }} />
                        <span className="min-w-0 flex-1"><span className="block truncate text-sm">{item.title}</span>{subtitle ? <span className="block truncate text-xs opacity-50">{subtitle}</span> : null}</span>
                    </button>
                    {item.format === "workflow" ? <button type="button" disabled={inserting} onClick={() => void insert(item.id)} aria-label={`插入流程：${item.title}`} className="mr-1 flex shrink-0 items-center gap-1 rounded px-2 py-1 text-xs hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10"><Plus className="size-3.5" />插入画布</button> : null}
                </div>;
            })}
            {total > 20 ? <div className="flex justify-between py-3 text-xs">
                <button type="button" disabled={loading || page === 1} onClick={() => setPage(page - 1)}>上一页</button>
                <span>{page}</span>
                <button type="button" disabled={loading || page * 20 >= total} onClick={() => setPage(page + 1)}>下一页</button>
            </div> : null}
        </div>
        {selected ? <TutorialDetail key={selected.id} adapter={adapter} item={selected} signal={ctx.signal} onClose={() => setSelected(null)} onInsert={insert} /> : null}
    </div>;
}

function Loading({ label }: { label: string }) {
    return <p role="status" className="flex items-center gap-2 px-2 py-3 text-xs opacity-60"><LoaderCircle className="size-4 animate-spin" />{label}</p>;
}

function LoadError({ message, retry }: { message: string; retry: () => void }) {
    return <p role="alert" className="px-2 py-3 text-sm text-destructive">{message}<button type="button" className="ml-2 underline" onClick={retry}>重试</button></p>;
}

function TutorialDetail({ adapter, item, signal, onClose, onInsert }: { adapter: CanvasTutorialLibrary; item: CanvasTutorialItem; signal: AbortSignal; onClose: () => void; onInsert: (id: string) => Promise<void> }) {
    const [result, setResult] = useState<State<WorkflowDocument>>({});
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        if (item.format !== "workflow") return;
        const controller = new AbortController();
        const active = AbortSignal.any([controller.signal, adapter.signal, signal]);
        setResult({});
        void adapter.load(item.id, active).then((flow) => {
            if (active.aborted) return;
            const error = flow ? workflowGraphError(flow) : "此教程已不是节点流程，请刷新列表";
            setResult(error ? { error } : { value: flow });
        }).catch((cause) => {
            if (!active.aborted) setResult({ error: getPluginErrorMessage(cause) || "教程流程加载失败" });
        });
        return () => controller.abort();
    }, [adapter, item, signal, retry]);

    const flow = result.value;
    return <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
        <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-2xl" aria-describedby={undefined}>
            <SheetHeader className="flex-row items-center justify-between border-b pr-12">
                <SheetTitle className="flex items-center gap-2">{item.format === "workflow" ? <Workflow className="size-4 shrink-0" /> : null}{item.title}</SheetTitle>
                {flow ? <Button size="sm" onClick={() => { onClose(); void onInsert(item.id); }}>插入画布</Button> : null}
            </SheetHeader>
            <div className="space-y-4 p-4">
                {item.format === "markdown" ? <Streamdown>{item.content}</Streamdown> : result.error ? <LoadError message={result.error} retry={() => setRetry((value) => value + 1)} /> : flow ? <>
                    {item.description ? <p className="text-sm text-muted-foreground">{item.description}</p> : null}
                    <p className="text-xs text-muted-foreground">{flow.nodes.length} 个节点 · {flow.connections.length} 条连线 · 插入后手动生成</p>
                    <WorkflowPreview flow={flow} />
                </> : <Loading label="正在读取流程…" />}
            </div>
        </SheetContent>
    </Sheet>;
}

function WorkflowPreview({ flow }: { flow: WorkflowDocument }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const left = Math.min(...flow.nodes.map((node) => node.position.x)) - 20;
    const top = Math.min(...flow.nodes.map((node) => node.position.y)) - 20;
    const right = Math.max(...flow.nodes.map((node) => node.position.x + node.width)) + 20;
    const bottom = Math.max(...flow.nodes.map((node) => node.position.y + node.height)) + 20;
    const byId = new Map(flow.nodes.map((node) => [node.id, node]));
    return <svg role="img" aria-label="节点流程预览" className="h-80 w-full rounded-xl border border-border" viewBox={`${left} ${top} ${right - left} ${bottom - top}`} style={{ background: theme.canvas.background }}>
        <title>节点流程预览</title>
        {flow.connections.map((edge) => {
            const from = byId.get(edge.fromNodeId), to = byId.get(edge.toNodeId);
            return from && to ? <line key={edge.id} x1={from.position.x + from.width} y1={from.position.y + from.height / 2} x2={to.position.x} y2={to.position.y + to.height / 2} stroke={theme.node.muted} strokeWidth={2} /> : null;
        })}
        {[...flow.nodes].sort((a, b) => Number(b.type === "group") - Number(a.type === "group")).map((node) => <g key={node.id} transform={`translate(${node.position.x} ${node.position.y})`}>
            <rect width={node.width} height={node.height} rx={10} fill={node.type === "group" ? "none" : theme.node.panel} stroke={theme.node.stroke} strokeDasharray={node.type === "group" ? "6 4" : undefined} />
            {node.type === "image" && node.metadata?.content ? <image href={node.metadata.content} x={8} y={32} width={Math.max(0, node.width - 16)} height={Math.max(0, node.height - 40)} preserveAspectRatio="xMidYMid meet" /> : null}
            <text x={12} y={23} fill={theme.node.text} fontSize={14}>{node.title.slice(0, 24) || node.type}</text>
            {node.type !== "image" && node.type !== "group" ? <text x={12} y={48} fill={theme.node.muted} fontSize={12}>{(node.metadata?.prompt || (node.type === "text" ? node.metadata?.content : "") || node.type).slice(0, 24)}</text> : null}
        </g>)}
    </svg>;
}
