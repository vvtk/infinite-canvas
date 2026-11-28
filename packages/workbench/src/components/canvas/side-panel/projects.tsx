import { useRef, useState, type ComponentProps } from "react";
import { useNavigate } from "react-router-dom";
import { Folder, LayoutGrid, LoaderCircle, Pencil, Plus, Trash2 } from "lucide-react";
import type { PluginCanvasSideTab } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { CanvasDialog } from "../canvas-dialog";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { useCanvasProjectActions } from "@workbench/hooks/use-canvas-project-actions";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";

export function CanvasProjectsTab({ ctx }: ComponentProps<PluginCanvasSideTab["Content"]>) {
    const navigate = useNavigate();
    const projects = useCanvasStore((state) => state.projects);
    const deletions = useCanvasStore((state) => state.projectDeletions);
    const projectId = ctx.canvas().projectId;
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { scope, createProject, renameProject, deleteProjects, creating } = useCanvasProjectActions(`sidebar:${projectId}`, ctx.scope.signal);
    const [editing, setEditing] = useState<{ id: string; title: string } | null>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    const busy = useRef(false);
    const create = async () => {
        const id = await createProject(`无限画布 ${projects.length + 1}`);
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
            const next = projects.find((project) => project.id !== deleteId);
            if (await deleteProjects([deleteId])) {
                if (deleteId === projectId) navigate(next ? `/canvas/${next.id}` : "/canvas");
                setDeleteId(null);
            }
        } finally { busy.current = false; setPending(false); }
    };
    const actionClass = "grid size-7 shrink-0 place-items-center rounded transition hover:bg-black/5 focus-visible:outline disabled:opacity-40 dark:hover:bg-white/10";
    return <div className="flex h-full flex-col">
        <button type="button" disabled={creating || !scope} aria-busy={creating} onClick={() => void create()} className="m-2.5 flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg text-sm transition hover:bg-black/5 disabled:opacity-40 dark:hover:bg-white/10">{creating ? <LoaderCircle className="size-4 animate-spin" /> : <Plus className="size-4" />}新建画布</button>
        <div className="flex items-center justify-between px-3 py-2 text-xs opacity-60"><span>我的项目</span><span>{projects.length}</span></div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {projects.map((project) => <div key={project.id} className="mb-1 flex items-center gap-1 rounded-lg px-2 py-2" style={project.id === projectId ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : undefined}>
                <button type="button" aria-current={project.id === projectId ? "page" : undefined} disabled={Boolean(deletions[project.id])} onClick={() => navigate(`/canvas/${project.id}`)} className="flex min-w-0 flex-1 items-center gap-3 text-left text-sm disabled:opacity-40">{project.id === projectId ? <LayoutGrid className="size-5 shrink-0" /> : <Folder className="size-5 shrink-0 opacity-70" />}<span className="truncate">{project.title}</span></button>
                <button type="button" className={actionClass} disabled={Boolean(deletions[project.id])} title="重命名" aria-label={`重命名 ${project.title}`} onClick={() => setEditing({ id: project.id, title: project.title })}><Pencil className="size-3.5" /></button>
                <button type="button" className={actionClass} title="删除项目" aria-label={`删除 ${project.title}`} onClick={() => setDeleteId(project.id)}><Trash2 className="size-3.5" /></button>
            </div>)}
            {!projects.length && <p className="py-8 text-center text-sm opacity-50">暂无项目</p>}
        </div>
        <CanvasDialog width={360} title="重命名画布" open={Boolean(editing)} onClose={() => { if (!busy.current) setEditing(null); }}>
            <input aria-label="画布名称" autoFocus value={editing?.title ?? ""} disabled={pending} onChange={(event) => setEditing((value) => value && ({ ...value, title: event.target.value }))} onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) void saveTitle(); }} className="my-3 w-full rounded border bg-transparent px-3 py-2 text-sm outline-none focus-visible:ring-1" style={{ borderColor: theme.toolbar.border }} />
            <footer className="flex justify-end gap-2"><Button variant="ghost" disabled={pending} onClick={() => setEditing(null)}>取消</Button><Button variant="ghost" disabled={pending || !editing?.title.trim()} onClick={() => void saveTitle()}>保存</Button></footer>
        </CanvasDialog>
        <CanvasDialog title="删除画布？" description="节点、连线和聊天记录将一起移除。" open={Boolean(deleteId)} onClose={() => { if (!busy.current) setDeleteId(null); }}>
            <footer className="mt-3 flex justify-end gap-2"><Button data-cancel variant="ghost" disabled={pending} onClick={() => setDeleteId(null)}>取消</Button><Button variant="destructive" disabled={pending} aria-busy={pending} onClick={() => void remove()}>删除</Button></footer>
        </CanvasDialog>
    </div>;
}
