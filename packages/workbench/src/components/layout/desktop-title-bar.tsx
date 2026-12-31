import { ArrowLeft, ArrowRight, PanelLeft } from "lucide-react";
import { Menubar } from "radix-ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { APP_VERSION } from "@workbench/constant/env";
import { useCanvasProjectActions } from "@workbench/hooks/use-canvas-project-actions";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { useCanvasSidePanelStore } from "@workbench/stores/use-canvas-side-panel-store";
import { useConfigStore } from "@workbench/stores/use-config-store";
import { useCreateSessionStore } from "@workbench/stores/use-create-session-store";
import { ownerOf, useCreativeProjects } from "@workbench/stores/use-creative-project-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";

import { DesktopFeedback } from "./desktop-feedback";
import { DesktopInstalls } from "./desktop-installs";
import { DesktopUpdate, type UpdateState } from "./desktop-update";

declare global {
    interface Window {
        canvasDesktop?: {
            platform: string; arch: string;
            startup(phase: "projects" | "plugins" | "rendering" | "ready" | "failed"): void;
            updating(): boolean;
            update(action: "check" | "recheck" | "skip" | "close" | "download" | "cancel" | "install" | "show" | "recover"): void;
            onUpdate(callback: (state: UpdateState) => void): () => void;
            onInstallProgress(callback: (event: import("@infinite-canvas/shared/install-progress").InstallEvent) => void): () => void;
            finishPluginLoad(id: string, success: boolean): void;
            forgetInstalls(ids: string[]): void;
            onNativeMcp(callback: (state: import("@infinite-canvas/shared/agent-runtime").NativeMcpSnapshot) => void): () => void;
            autocad?: boolean;
            sketchup?: boolean;
            selectFolder(): Promise<string | undefined>;
            login(): Promise<string>;
            syncTheme(theme: { mode: "light" | "dark"; background: string; foreground: string; muted: string; accent: string; accentText: string }): void;
            tray?: {
                recent(entries: { kind: "canvas" | "session"; id: string; label: string }[]): void;
                onFeedback(callback: () => void): () => void;
                onNavigate(callback: (path: string) => void): () => void;
            };
            titleBar(action: "hide" | "theme" | "fullscreen" | "close" | "edit", value?: string): void;
        };
    }
}

const button = "grid size-8 @max-[280px]:size-6 shrink-0 place-items-center rounded-md hover:bg-foreground/8 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-35";
const edits = [["撤销", "Z"], ["重做", "Y"], ["剪切", "X"], ["复制", "C"], ["粘贴", "V"], ["全选", "A"]];

type Item = { label: string; run?: () => void; disabled?: boolean } | "separator";

export function DesktopTitleBar({ canvas, collapsed, onToggle }: { canvas: boolean; collapsed: boolean; onToggle?: () => void }) {
    const { titleBar, tray } = window.canvasDesktop!;
    const { navigation } = window as Window & { navigation: { canGoBack: boolean; canGoForward: boolean } };
    const navigate = useNavigate();
    const theme = useThemeStore(state => state.theme);
    const appearance = useThemeStore(state => state.appearance);
    const panelOpen = useCanvasSidePanelStore(state => state.panelOpen);
    const toggle = canvas ? useCanvasSidePanelStore.getState().togglePanel : onToggle;
    const expanded = canvas ? panelOpen : !collapsed;
    const sidebarLabel = expanded ? "收起侧栏" : "展开侧栏";
    const { scope, createProject, creating } = useCanvasProjectActions("desktop-title-bar");
    const helpTrigger = useRef<HTMLButtonElement>(null);
    const [feedbackOpen, setFeedbackOpen] = useState(false);
    const [aboutOpen, setAboutOpen] = useState(false);
    const previousFocus = useRef<HTMLElement | null>(null);
    const custom = appearance && !appearance.useDefaultColors ? appearance : null;
    useLayoutEffect(() => {
        document.documentElement.style.setProperty("--workbench-titlebar-height", "max(36px, env(titlebar-area-height, 0px))");
        return () => { document.documentElement.style.removeProperty("--workbench-titlebar-height"); };
    }, []);
    useLayoutEffect(() => {
        titleBar("theme", custom && /^#[0-9a-f]{6}$/i.test(custom.text) ? custom.text : theme === "dark" ? "#ededed" : "#25282a");
    }, [custom, theme, titleBar]);

    useEffect(() => {
        if (!tray) return;
        const caption = (text: string) => text.replace(/\s+/g, " ").trim().replace(/^(.{22}).+$/u, "$1…");
        const sessions = useCreateSessionStore.getState();
        if (!sessions.hydrated) void sessions.load();
        let previous = "";
        const syncRecent = () => {
            const entries = [...useCanvasStore.getState().projects, ...useCreateSessionStore.getState().sessions];
            const time = (entry: typeof entries[number]) => typeof entry.updatedAt === "number" ? entry.updatedAt : Date.parse(entry.updatedAt);
            const recent = entries.sort((a, b) => time(b) - time(a)).slice(0, 8).map(entry => {
                const kind: "canvas" | "session" = "nodes" in entry ? "canvas" : "session";
                const type = kind === "canvas" ? "画布" : "对话";
                const project = ownerOf(`${kind}:${entry.id}`);
                return { kind, id: entry.id, label: `${caption(entry.title) || "未命名" + type}    ${caption(project?.name || type)}` };
            });
            const key = JSON.stringify(recent);
            if (previous !== key) tray.recent(recent);
            previous = key;
        };
        syncRecent();
        const stop = [
            tray.onFeedback(() => setFeedbackOpen(true)),
            tray.onNavigate(path => void navigate(path)),
            useCanvasStore.subscribe((next, prev) => { if (next.projects !== prev.projects) syncRecent(); }),
            useCreateSessionStore.subscribe(syncRecent), useCreativeProjects.subscribe(syncRecent),
        ];
        return () => stop.forEach(unsubscribe => unsubscribe());
    }, [navigate, tray]);

    const menus: Record<string, Item[]> = {
        文件: [
            { label: "新建画布", disabled: !scope || creating, run: async () => {
                const id = await createProject(`无限画布 ${useCanvasStore.getState().projects.length + 1}`);
                if (id) void navigate(`/canvas/${id}`);
            } },
            { label: "画布库", run: () => navigate("/canvas") },
            { label: "设置", run: () => useConfigStore.getState().openConfigDialog(false, "builtin:account") },
            ...(tray ? [{ label: "隐藏到托盘", run: () => titleBar("hide") }] : []),
            { label: "关闭窗口", run: () => titleBar("close") },
        ],
        编辑: edits.map(([label, key]) => ({ label, run: () => {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
            previousFocus.current?.focus({ preventScroll: true });
            titleBar("edit", key);
        } })),
        视图: [
            { label: sidebarLabel, run: toggle },
            { label: theme === "dark" ? "切换到浅色主题" : "切换到深色主题", run: () => useThemeStore.getState().setTheme(theme === "dark" ? "light" : "dark") },
            { label: "切换全屏", run: () => titleBar("fullscreen") },
        ],
        帮助: [
            { label: "使用文档", run: () => toast.info("使用文档开发中", workbenchMessageOptions.info) },
            { label: "需求反馈", run: () => setFeedbackOpen(true) },
            "separator",
            { label: "检测更新…", run: () => window.canvasDesktop!.update("check") },
            { label: "关于无限画布", run: () => setAboutOpen(true) },
        ],
    };

    return <header data-canvas-shortcuts-ignore className="shrink-0 select-none text-muted-foreground [-webkit-app-region:drag]"
        style={{ background: custom ? "var(--sidebar)" : "color-mix(in srgb, var(--background), light-dark(var(--color-sky-700), var(--foreground)) 8%)" }}>
        <div className="@container flex items-center overflow-hidden pl-1" style={{ marginLeft: "env(titlebar-area-x, 0px)", width: "env(titlebar-area-width, 100%)", height: "var(--workbench-titlebar-height)" }}>
            <div className="flex items-center gap-0.5 @max-[240px]:hidden [-webkit-app-region:no-drag] [&_svg]:size-4 [&_svg]:stroke-[1.6]">
                <button type="button" className={button} title="后退" aria-label="后退" disabled={!navigation.canGoBack} onClick={() => navigate(-1)}><ArrowLeft /></button>
                <button type="button" className={button} title="前进" aria-label="前进" disabled={!navigation.canGoForward} onClick={() => navigate(1)}><ArrowRight /></button>
                <button type="button" className={button} title={sidebarLabel} aria-label={sidebarLabel} aria-expanded={expanded} disabled={!toggle} onClick={toggle}><PanelLeft /></button>
            </div>
            <Menubar.Root aria-label="应用菜单" className="ml-1 flex text-sm [-webkit-app-region:no-drag]" onPointerDownCapture={() => {
                if (document.activeElement instanceof HTMLElement && !document.activeElement.closest('[role="menubar"],[role="menu"]')) previousFocus.current = document.activeElement;
            }}>
                {Object.entries(menus).map(([label, items]) => <Menubar.Menu key={label}>
                    <Menubar.Trigger ref={label === "帮助" ? helpTrigger : undefined} className="h-7 rounded-md px-3 whitespace-nowrap @max-[340px]:px-1.5 @max-[280px]:px-1 hover:bg-foreground/8 hover:text-foreground focus-visible:bg-foreground/10 focus-visible:text-foreground focus-visible:outline-none data-[state=open]:bg-foreground/10 data-[state=open]:text-foreground">{label}</Menubar.Trigger>
                    <Menubar.Portal>
                        <Menubar.Content align="start" sideOffset={4} data-canvas-shortcuts-ignore className="z-[1400] min-w-44 rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-lg [-webkit-app-region:no-drag]">
                            {items.map(item => item === "separator" ? <Menubar.Separator key={item} className="-mx-1 my-1 h-px bg-border" /> :
                                <Menubar.Item key={item.label} disabled={item.disabled || !item.run} onSelect={item.run} className="rounded-md px-3 py-1.5 outline-none select-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:text-accent-foreground">{item.label}</Menubar.Item>)}
                        </Menubar.Content>
                    </Menubar.Portal>
                </Menubar.Menu>)}
            </Menubar.Root>
            {feedbackOpen && <DesktopFeedback onClose={() => setFeedbackOpen(false)} returnFocus={() => helpTrigger.current?.focus()} />}
            <div className="ml-auto mr-2 flex min-w-0 items-center gap-1">
                <DesktopInstalls returnFocus={() => helpTrigger.current?.focus()} />
                <DesktopUpdate returnFocus={() => helpTrigger.current?.focus()} />
            </div>
            <Dialog open={aboutOpen} onOpenChange={setAboutOpen}>
                <DialogContent className="justify-items-center gap-2 py-8 sm:max-w-xs [-webkit-app-region:no-drag]"
                    onCloseAutoFocus={event => { event.preventDefault(); helpTrigger.current?.focus(); }}>
                    <span aria-hidden className="mb-1 size-12 bg-foreground" style={{ mask: "url(/logo.svg) center / contain no-repeat" }} />
                    <DialogTitle>无限画布</DialogTitle>
                    <DialogDescription>桌面版 {APP_VERSION}</DialogDescription>
                </DialogContent>
            </Dialog>
        </div>
    </header>;
}
