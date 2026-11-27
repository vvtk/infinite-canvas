import { useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowLeft, BookOpen, Globe, Images, LayoutGrid, Library, LoaderCircle, MessageSquareText, Puzzle, Save } from "lucide-react";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import { motion } from "motion/react";
import { canvasSideTabs } from "@infinite-canvas/plugin-sdk/builtin";
import type { PluginCanvasSideTab } from "@infinite-canvas/plugin-sdk";
import type { RegisteredContribution, ScopeBinding } from "@infinite-canvas/plugin-sdk/runtime";
import type { PluginScope } from "@infinite-canvas/plugin-sdk/scope";
import { PluginBoundary } from "@workbench/components/plugins/plugin-contributions";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import type { CanvasViewController } from "@workbench/lib/canvas/canvas-view";
import { createCanvasSideTabScope, resolveCanvasSideTabs } from "@workbench/lib/plugins/canvas-side-tabs";
import { getPluginContributions } from "@workbench/lib/plugins/runtime";
import { CANVAS_SIDE_PANEL_MAX_WIDTH, CANVAS_SIDE_PANEL_MIN_WIDTH, CANVAS_SIDE_PANEL_MOTION_MS, useCanvasSidePanelStore } from "@workbench/stores/use-canvas-side-panel-store";
import { usePluginStore } from "@workbench/stores/use-plugin-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { registerBuiltinSideTabs } from "./builtin-side-tabs";

registerBuiltinSideTabs();

const PANEL_MOTION_SECONDS = CANVAS_SIDE_PANEL_MOTION_MS / 1000;
const PANEL_EASE = [0.22, 1, 0.36, 1] as const;

export function CanvasSidePanel({ view, session }: { view: CanvasViewController; session: CanvasSession }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const expanded = useCanvasSidePanelStore((state) => state.expanded);
    const [saving, setSaving] = useState(false);
    const savePending = useRef(false);
    const selectedTab = useCanvasSidePanelStore((state) => state.selectedTab);
    const width = useCanvasSidePanelStore((state) => state.width);
    const panelOpen = useCanvasSidePanelStore((state) => state.panelOpen);
    const panelMounted = useCanvasSidePanelStore((state) => state.panelMounted);
    const panelClosing = useCanvasSidePanelStore((state) => state.panelClosing);
    const setWidth = useCanvasSidePanelStore((state) => state.setWidth);
    const [resizing, setResizing] = useState(false);
    const resizeCleanup = useRef<(() => void) | null>(null);
    const navButtons = useRef(new Map<string, HTMLButtonElement>());
    const backButton = useRef<HTMLButtonElement>(null);
    const wasExpanded = useRef(expanded);
    useLayoutEffect(() => {
        if (wasExpanded.current !== expanded) {
            if (expanded) backButton.current?.focus();
            else navButtons.current.get(selectedTab)?.focus();
        }
        wasExpanded.current = expanded;
    }, [expanded, selectedTab]);
    const viewId = useId();
    usePluginStore((state) => state.revision);
    const { tabs, activeId } = resolveCanvasSideTabs(selectedTab);
    const selectedEntry = tabs.find(({ entry }) => entry.id === activeId)?.entry;
    const [active, setActive] = useState<{ owner: CanvasViewController; entry: RegisteredContribution<PluginCanvasSideTab>; scope: PluginScope; binding: ScopeBinding } | null>(null);
    useLayoutEffect(() => {
        if (!activeId) return;
        if (useCanvasSidePanelStore.getState().selectedTab !== activeId) useCanvasSidePanelStore.setState({ selectedTab: activeId });
        let scope: PluginScope | undefined;
        const sync = () => {
            const state = useCanvasSidePanelStore.getState();
            if (!state.expanded) { scope?.cancel(); void scope?.close().catch((error) => console.error("[plugins] canvas side tab cleanup failed", error)); return; }
            if (!state.panelOpen || state.selectedTab !== activeId || view.scope.signal.aborted || selectedEntry!.signal.aborted || (scope && !scope.signal.aborted)) return;
            scope = createCanvasSideTabScope(activeId, view.scope.signal, selectedEntry!.signal);
            const binding: ScopeBinding = { ...view.scope, kind: "view", viewId, signal: scope.signal };
            setActive({ owner: view, entry: selectedEntry!, scope, binding });
        };
        const unsubscribe = useCanvasSidePanelStore.subscribe(sync);
        sync();
        return () => {
            unsubscribe();
            scope?.cancel();
            void scope?.close().catch((error) => console.error("[plugins] canvas side tab cleanup failed", error));
        };
    }, [activeId, selectedEntry, selectedTab, view, viewId]);
    useLayoutEffect(() => {
        const cancel = () => {
            resizeCleanup.current?.();
            useCanvasSidePanelStore.setState({ selectedTab: "builtin:canvas" });
        };
        view.scope.signal.addEventListener("abort", cancel, { once: true });
        return () => { view.scope.signal.removeEventListener("abort", cancel); cancel(); };
    }, [view]);
    const current = panelOpen && expanded && active?.owner === view && active.entry === selectedEntry && !active.scope.signal.aborted ? getPluginContributions(canvasSideTabs, active.binding, active.scope).find(({ entry }) => entry.id === activeId) : undefined;
    const contentView = useMemo(() => current ? view.bind(current.ctx, current.entry.id) : null, [current?.ctx, current?.entry, view]);
    const Content = current?.item.Content;
    const startResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
        resizeCleanup.current?.();
        const startX = event.clientX;
        const startWidth = width;
        const onMove = (moveEvent: PointerEvent) => {
            setWidth(Math.min(CANVAS_SIDE_PANEL_MAX_WIDTH, Math.max(CANVAS_SIDE_PANEL_MIN_WIDTH, startWidth + moveEvent.clientX - startX)));
        };
        const release = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", release);
            window.removeEventListener("pointercancel", release);
            window.removeEventListener("blur", release);
            resizeCleanup.current = null;
            setResizing(false);
        };
        resizeCleanup.current = release;
        setResizing(true);
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", release);
        window.addEventListener("pointercancel", release);
        window.addEventListener("blur", release);
    };

    const save = async () => {
        if (savePending.current || session.signal.aborted) return;
        savePending.current = true;
        setSaving(true);
        try {
            await session.flush();
            if (!session.signal.aborted) toast.success("画布已保存", workbenchMessageOptions.success);
        } catch (error) {
            console.error("[canvas] sidebar save", error);
            if (!session.signal.aborted) toast.error("画布保存失败，请重试。", workbenchMessageOptions.error);
        } finally {
            savePending.current = false;
            if (!session.signal.aborted) setSaving(false);
        }
    };
    const icons: Record<string, typeof Library> = {
        "builtin:projects": Library, "builtin:tutorials": BookOpen, "builtin:canvas": LayoutGrid,
        "builtin:assets": Images, "builtin:public-assets": Globe, "builtin:prompts": MessageSquareText,
    };
    const buttonClass = "grid size-9 shrink-0 place-items-center rounded-lg transition hover:bg-black/5 focus-visible:outline focus-visible:outline-2 disabled:opacity-40 dark:hover:bg-white/10";
    if (!panelMounted) return null;
    return <motion.div className={expanded ? "relative z-[60] flex h-full shrink-0" : "pointer-events-none absolute inset-y-0 left-5 z-[60]"} initial={{ width: 0, opacity: 0 }} animate={{ width: panelOpen ? (expanded ? width + 1 : 56) : 0, opacity: panelOpen ? 1 : 0 }} transition={{ duration: resizing ? 0 : PANEL_MOTION_SECONDS, ease: PANEL_EASE }} style={{ overflow: expanded ? "clip" : "visible", pointerEvents: panelClosing ? "none" : undefined }}>
        <motion.aside className={expanded ? "pointer-events-auto relative flex h-full shrink-0 flex-col overflow-hidden border-r" : "pointer-events-auto absolute left-0 top-1/2 flex max-h-[calc(100%_-_2rem)] -translate-y-1/2 flex-col items-center gap-1 overflow-y-auto rounded-xl border p-2 backdrop-blur"} initial={{ x: -48 }} animate={{ x: panelClosing ? -28 : 0 }} transition={{ duration: resizing ? 0 : PANEL_MOTION_SECONDS, ease: PANEL_EASE }} style={{ width: expanded ? width : 56, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text, boxShadow: expanded ? undefined : theme.toolbar.shadow }} data-canvas-no-zoom aria-label="画布左侧栏" inert={panelClosing}>
            {expanded ? <>
                <div className="flex h-14 shrink-0 items-center gap-3 border-b px-3" style={{ borderColor: theme.toolbar.border }}>
                    <button ref={backButton} type="button" className={buttonClass} aria-label="返回图标栏" title="返回图标栏" onClick={() => { resizeCleanup.current?.(); useCanvasSidePanelStore.getState().setExpanded(false); }}><ArrowLeft className="size-4" /></button>
                    <span className="min-w-0 truncate font-semibold">{tabs.find(({ entry }) => entry.id === activeId)?.item.title}</span>
                </div>
                <div className="min-h-0 flex-1 overflow-hidden">
                    {Content && current && contentView ? <PluginBoundary key={`${current.entry.id}:${current.entry.instanceId}`} pluginId={current.ctx.id} contributionId={`${current.entry.point}/${current.entry.id}`} callbackName="Content" resetKey={current.ctx}><Content ctx={current.ctx} view={contentView} /></PluginBoundary> : null}
                </div>
                <button type="button" className="absolute inset-y-0 right-0 z-40 w-2 cursor-col-resize focus-visible:outline" onPointerDown={startResize} onKeyDown={(event) => {
                    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                    event.preventDefault();
                    setWidth(Math.min(CANVAS_SIDE_PANEL_MAX_WIDTH, Math.max(CANVAS_SIDE_PANEL_MIN_WIDTH, width + (event.key === "ArrowRight" ? 10 : -10))));
                }} aria-label="调整左侧面板宽度" />
            </> : <>
                {tabs.map(({ item, entry }) => {
                    const Icon = icons[entry.id] ?? Puzzle;
                    return <button key={entry.id} ref={(element) => { if (element) navButtons.current.set(entry.id, element); else navButtons.current.delete(entry.id); }} type="button" className={buttonClass} aria-label={item.title} title={item.title} onClick={() => useCanvasSidePanelStore.setState({ selectedTab: entry.id, expanded: true })}>{item.icon ?? <Icon className="size-4.5" />}</button>;
                })}
                <div className="my-1 h-px w-6 shrink-0" style={{ background: theme.toolbar.border }} />
                <button type="button" className={buttonClass} aria-label="保存画布" title="保存画布" aria-busy={saving} disabled={saving} onClick={() => void save()}>{saving ? <LoaderCircle className="size-4.5 animate-spin" /> : <Save className="size-4.5" />}</button>
            </>}
        </motion.aside>
    </motion.div>;
}
