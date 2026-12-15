import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type MouseEventHandler } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronRight, Ellipsis, Folder, FolderInput, FolderOpen, FolderOutput, LayoutGrid, LoaderCircle, Pencil, Pin, Plus, SquarePen, Trash2 } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import type { PluginCanvasSideTab } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { CanvasDialog } from "../canvas-dialog";
import { ProjectDialog } from "@workbench/components/layout/creative-projects";
import type { CreativeProject } from "@infinite-canvas/shared/creative-project";
import { assignProject, loadProjects, ownerOf, useCreativeProjects, useProjectRuns } from "@workbench/stores/use-creative-project-store";
import { useCanvasSidePanelStore } from "@workbench/stores/use-canvas-side-panel-store";
import { useCanvasStore, type CanvasProject } from "@workbench/stores/canvas/use-canvas-store";
import { useCanvasProjectActions } from "@workbench/hooks/use-canvas-project-actions";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";

const archiveKey = "section:archived";
const rowClass = "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm transition hover:bg-black/5 dark:hover:bg-white/10";
const headingClass = "flex w-full items-center justify-between px-2 py-2 text-xs opacity-60";
const actionClass = "grid size-7 shrink-0 place-items-center rounded-md transition hover:bg-black/5 focus-visible:outline dark:hover:bg-white/10";
const rowActionClass = `${actionClass} any-pointer-fine:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100`;

function SectionHeading({ title, count, label, onCreate, disabled }: {
    title: string; count: number; label: string; onCreate: MouseEventHandler<HTMLButtonElement>; disabled?: boolean;
}) {
    return <div className="flex h-8 items-center gap-1 pl-2 pr-1 text-xs not-first:mt-3">
        <span className="mr-auto opacity-60">{title}</span><span className="opacity-60">{count}</span>
        <button type="button" title={label} aria-label={label} className={`${actionClass} disabled:opacity-40`} disabled={disabled} onClick={onCreate}>
            <Plus className="size-4 opacity-75" />
        </button>
    </div>;
}

function toggleFolder(id: string) {
    useCanvasSidePanelStore.setState(({ openProjectFolders: ids }) => ({
        openProjectFolders: ids.includes(id) ? ids.filter(key => key !== id) : [...ids, id],
    }));
}

function revealCurrent(node: HTMLButtonElement | null) {
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

const menuClass = "workbench-dialog z-[1000] min-w-40 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg outline-none";
const itemClass = "flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-sm outline-none data-highlighted:bg-accent data-disabled:cursor-default data-disabled:opacity-40 [&_svg]:size-3.5 [&_svg]:shrink-0";

function CanvasRowMenu({ canvas, projects, onRename, onMove, onDelete }: {
    canvas: CanvasProject;
    projects: CreativeProject[];
    onRename: () => void;
    onMove: (target?: CreativeProject) => void;
    onDelete: () => void;
}) {
    const member = `canvas:${canvas.id}` as const;
    const owner = useCreativeProjects(s => ownerOf(member, s));
    const running = useProjectRuns(s => Boolean(s[member]));
    const deletion = useCanvasStore(s => s.projectDeletions[canvas.id]);
    const trigger = useRef<HTMLButtonElement>(null);
    const showDialog = (open: () => void) => {
        trigger.current?.focus({ preventScroll: true });
        open();
    };
    const canMove = !running && !deletion;
    return <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild>
            <button ref={trigger} type="button" title="更多操作" aria-label={`更多操作：${canvas.title || "未命名画布"}`} disabled={deletion === "pending"}
                className={rowActionClass}>
                <Ellipsis className="size-4" />
            </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
            <DropdownMenu.Content data-canvas-no-zoom data-canvas-shortcuts-ignore className={menuClass} align="end" sideOffset={4} collisionPadding={8}
                onCloseAutoFocus={event => { if (document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')) event.preventDefault(); }}>
                <DropdownMenu.Item className={itemClass} disabled={Boolean(deletion)} onSelect={() => showDialog(onRename)}><Pencil />重命名</DropdownMenu.Item>
                <DropdownMenu.Sub>
                    <DropdownMenu.SubTrigger className={itemClass} disabled={!canMove || !projects.some(p => p.id !== owner?.id)}>
                        <FolderInput />移动到项目<ChevronRight className="ml-auto" />
                    </DropdownMenu.SubTrigger>
                    <DropdownMenu.Portal>
                        <DropdownMenu.SubContent data-canvas-no-zoom data-canvas-shortcuts-ignore collisionPadding={8}
                            className={`${menuClass} thin-scrollbar max-h-[var(--radix-dropdown-menu-content-available-height)] max-w-[min(18rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain`}>
                            {projects.map(p => p.id !== owner?.id && <DropdownMenu.Item key={p.id} className={itemClass} title={p.name} onSelect={() => showDialog(() => onMove(p))}>
                                <Folder /><span className="truncate">{p.name}</span>
                            </DropdownMenu.Item>)}
                        </DropdownMenu.SubContent>
                    </DropdownMenu.Portal>
                </DropdownMenu.Sub>
                {owner && <DropdownMenu.Item className={itemClass} disabled={!canMove} onSelect={() => showDialog(onMove)}><FolderOutput />移出项目</DropdownMenu.Item>}
                {running && <p className="px-2.5 py-1 text-xs opacity-60">请先停止任务再移动</p>}
                <DropdownMenu.Separator className="my-1 h-px bg-border" />
                <DropdownMenu.Item className={`${itemClass} text-destructive`} onSelect={() => showDialog(onDelete)}><Trash2 />删除画布</DropdownMenu.Item>
            </DropdownMenu.Content>
        </DropdownMenu.Portal>
    </DropdownMenu.Root>;
}

export function CanvasProjectsTab({ ctx }: ComponentProps<PluginCanvasSideTab["Content"]>) {
    const navigate = useNavigate();
    const canvases = useCanvasStore((state) => state.projects);
    const deletions = useCanvasStore((state) => state.projectDeletions);
    const projectId = ctx.canvas().projectId;
    const { projects, members, ready, error } = useCreativeProjects();
    const owner = ownerOf(`canvas:${projectId}`);
    const openFolders = useCanvasSidePanelStore(s => s.openProjectFolders);
    const panelOpen = useCanvasSidePanelStore(s => s.panelOpen);
    const { groups, ungrouped, active, archived } = useMemo(() => {
        const groups = new Map<string, CanvasProject[]>(projects.map(p => [p.id, []]));
        const ungrouped: CanvasProject[] = [];
        for (const canvas of [...canvases].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
            const id = members[`canvas:${canvas.id}`]?.creativeProjectId;
            const group = id ? groups.get(id) : undefined;
            (group ?? ungrouped).push(canvas);
        }
        return { groups, ungrouped, active: projects.filter(p => !p.archived), archived: projects.filter(p => p.archived && groups.get(p.id)?.length) };
    }, [canvases, projects, members]);
    useLayoutEffect(() => {
        if (!panelOpen || !owner) return;
        useCanvasSidePanelStore.setState(({ openProjectFolders: ids }) => ({
            openProjectFolders: [...new Set([...ids, owner.id, ...(owner.archived ? [archiveKey] : [])])],
        }));
    }, [panelOpen, projectId, owner?.id, owner?.archived]);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { scope, createProject, renameProject, deleteProjects, creating } = useCanvasProjectActions(`sidebar:${projectId}`, ctx.scope.signal);
    const [projectTrigger, setProjectTrigger] = useState<HTMLButtonElement | null>(null);
    const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [moving, setMoving] = useState<{ id: string; title: string; target?: CreativeProject } | null>(null);
    const movingOwner = moving && ownerOf(`canvas:${moving.id}`);
    const moveBlocked = useProjectRuns(s => Boolean(moving && s[`canvas:${moving.id}`]));
    const [pending, setPending] = useState(false);
    const busy = useRef(false);
    const create = async (target?: CreativeProject) => {
        if (!ready || target?.archived) return;
        const title = target ? `${target.name} ${(groups.get(target.id)?.length ?? 0) + 1}` : `无限画布 ${canvases.length + 1}`;
        const id = await createProject(title, target?.id);
        if (id && scope && !scope.signal.aborted) navigate(`/canvas/${id}`);
    };
    const saveTitle = async () => {
        if (!editing || busy.current || !editing.title.trim()) return;
        busy.current = true;
        setPending(true);
        try {
            if (await renameProject(editing.id, editing.title.trim())) setEditing(null);
        } finally { busy.current = false; setPending(false); }
    };
    const remove = async () => {
        if (!deleteId || busy.current) return;
        busy.current = true;
        setPending(true);
        try {
            if (await deleteProjects([deleteId])) setDeleteId(null);
        } finally { busy.current = false; setPending(false); }
    };
    const move = async () => {
        if (!moving || busy.current || moveBlocked) return;
        busy.current = true;
        setPending(true);
        try {
            await assignProject(`canvas:${moving.id}`, moving.target?.id);
            if (ctx.scope.signal.aborted) return;
            if (moving.target && !useCanvasSidePanelStore.getState().openProjectFolders.includes(moving.target.id)) toggleFolder(moving.target.id);
            setMoving(null);
            toast.success(moving.target ? `已移动到「${moving.target.name}」` : "画布已移出项目", workbenchMessageOptions.success);
        } catch {
            toast.error("移动失败，请检查项目状态后重试。", workbenchMessageOptions.error);
        } finally { busy.current = false; setPending(false); }
    };
    const renderCanvas = (canvas: CanvasProject) => {
        const current = canvas.id === projectId;
        const title = canvas.title || "未命名画布";
        return <div key={canvas.id} className="group flex h-8 items-center rounded-md pr-1 hover:bg-black/5 dark:hover:bg-white/10"
            style={current ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : undefined}>
            <button type="button" ref={current ? revealCurrent : undefined} aria-current={current ? "page" : undefined} title={title}
                disabled={Boolean(deletions[canvas.id])} onClick={() => { if (!current) navigate(`/canvas/${encodeURIComponent(canvas.id)}`); }}
                className={`flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm disabled:opacity-40 ${current ? "font-medium" : "opacity-75"}`}>
                <LayoutGrid className="size-3.5 shrink-0 opacity-70" /><span className="truncate">{title}</span>
            </button>
            <CanvasRowMenu canvas={canvas} projects={active} onRename={() => setEditing({ id: canvas.id, title: canvas.title })}
                onMove={target => setMoving({ id: canvas.id, title, target })} onDelete={() => setDeleteId(canvas.id)} />
        </div>;
    };
    const renderFolder = (project: CreativeProject) => {
        const open = openFolders.includes(project.id);
        const Icon = open ? FolderOpen : Folder;
        const children = groups.get(project.id) ?? [];
        return <div key={project.id}>
            <div className="group flex items-center rounded-md pr-1 hover:bg-black/5 dark:hover:bg-white/10">
                <button type="button" className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-sm" title={project.name} aria-expanded={open} onClick={() => toggleFolder(project.id)}>
                    <Icon className="size-4 shrink-0" /><span className="truncate">{project.name}</span>
                    {project.pinned && <Pin className="size-3 shrink-0 opacity-60" />}
                </button>
                {!project.archived && <button type="button" className={rowActionClass} title="新建画布" aria-label={`在「${project.name}」新建画布`}
                    disabled={creating || !scope} onClick={() => void create(project)}>
                    <SquarePen className="size-3.5 opacity-75" />
                </button>}
            </div>
            {open && <div role="group" aria-label={`${project.name}的画布`} className="space-y-0.5 pl-4">
                {children.length ? children.map(renderCanvas) : <p className="px-2 py-1.5 text-xs opacity-60">暂无画布</p>}
            </div>}
        </div>;
    };
    const archiveOpen = openFolders.includes(archiveKey);
    return <div className="flex h-full flex-col">
        <button type="button" disabled={creating || !scope || !ready || owner?.archived} aria-busy={creating}
            title={owner?.archived ? "请先恢复已归档项目" : owner ? `在「${owner.name}」新建画布` : "新建未分组画布"} onClick={() => void create(owner)} className="m-2.5 flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg text-sm transition hover:bg-black/5 disabled:opacity-40 dark:hover:bg-white/10">{creating ? <LoaderCircle className="size-4 animate-spin" /> : <Plus className="size-4" />}新建画布</button>
        {owner?.archived && <p className="px-3 pb-2 text-center text-xs opacity-70">请先恢复已归档项目再新建画布</p>}
        <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {error ? <button type="button" className={rowClass} onClick={() => void loadProjects().catch(() => {})}>项目读取失败，点击重试</button>
                : !ready ? <p className={headingClass}>加载中…</p> : <>
                    <SectionHeading title="我的项目" count={active.length} label="新建项目" onCreate={event => setProjectTrigger(event.currentTarget)} />
                    {active.length ? active.map(renderFolder) : <p className="px-2 py-1 text-xs opacity-60">暂无项目</p>}
                    {archived.length > 0 && <>
                        <button type="button" aria-expanded={archiveOpen} className={`${headingClass} mt-3 rounded-md hover:bg-black/5 dark:hover:bg-white/10`} onClick={() => toggleFolder(archiveKey)}>
                            <span className="flex items-center gap-1"><ChevronRight className={`size-3 ${archiveOpen ? "rotate-90" : ""}`} />已归档项目</span>{archived.length}
                        </button>
                        {archiveOpen && archived.map(renderFolder)}
                    </>}
                    <SectionHeading title="未分组画布" count={ungrouped.length} label="新建未分组画布" disabled={creating || !scope} onCreate={() => void create()} />
                    {ungrouped.map(renderCanvas)}
                </>}
        </div>
        {projectTrigger && <ProjectDialog created={toggleFolder} close={() => {
            setProjectTrigger(null);
            requestAnimationFrame(() => projectTrigger.focus({ preventScroll: true }));
        }} />}
        <CanvasDialog title={moving?.target ? "移动画布" : "移出项目"} open={Boolean(moving)} closeDisabled={pending} onClose={() => setMoving(null)}
            description={`将画布「${moving?.title}」从「${movingOwner?.name || "未分组"}」移动到「${moving?.target?.name || "未分组"}」？画布和内部会话将一起移动，后续使用新归属的项目记忆。原项目的记忆和资产文件夹保持不变。`}>
            {moveBlocked && <p role="status" className="mt-2 text-sm">请先停止当前任务。</p>}
            <footer className="mt-3 flex justify-end gap-2">
                <Button data-cancel variant="ghost" disabled={pending} onClick={() => setMoving(null)}>取消</Button>
                <Button variant="ghost" disabled={pending || moveBlocked} aria-busy={pending} onClick={() => void move()}>确认移动</Button>
            </footer>
        </CanvasDialog>
        <CanvasDialog width={360} title="重命名画布" open={Boolean(editing)} onClose={() => { if (!busy.current) setEditing(null); }}>
            <input aria-label="画布名称" autoFocus value={editing?.title ?? ""} disabled={pending} onChange={(event) => setEditing((value) => value && ({ ...value, title: event.target.value }))} onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) void saveTitle(); }} className="my-3 w-full rounded border bg-transparent px-3 py-2 text-sm outline-none focus-visible:ring-1" style={{ borderColor: theme.toolbar.border }} />
            <footer className="flex justify-end gap-2"><Button variant="ghost" disabled={pending} onClick={() => setEditing(null)}>取消</Button><Button variant="ghost" disabled={pending || !editing?.title.trim()} onClick={() => void saveTitle()}>保存</Button></footer>
        </CanvasDialog>
        <CanvasDialog title="删除画布？" description="节点、连线和聊天记录将一起移除。" open={Boolean(deleteId)} onClose={() => { if (!busy.current) setDeleteId(null); }}>
            <footer className="mt-3 flex justify-end gap-2"><Button data-cancel variant="ghost" disabled={pending} onClick={() => setDeleteId(null)}>取消</Button><Button variant="destructive" disabled={pending} aria-busy={pending} onClick={() => void remove()}>删除</Button></footer>
        </CanvasDialog>
    </div>;
}
