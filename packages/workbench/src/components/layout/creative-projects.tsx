import { useState, type ReactNode } from "react";
import { Link, useMatch, useNavigate } from "react-router-dom";
import { Ellipsis, Folder, FolderOpen, Pin, Plus, SquarePen } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import type { CreativeProject } from "@infinite-canvas/shared/creative-project";
import { deleteProject, loadProjects, saveProject, useCreativeProjects } from "@workbench/stores/use-creative-project-store";

export function ProjectDialog({ project, initialName, close, created, remove }: {
    project?: CreativeProject; initialName?: string; close: () => void; created?: (id: string) => void; remove?: boolean;
}) {
    const [busy, setBusy] = useState(false);
    const navigate = useNavigate();
    const match = useMatch("/projects/:id");
    return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
        <DialogContent className="sm:max-w-md">
            <DialogHeader>
                <DialogTitle>{remove ? "删除项目" : project ? "项目设置" : "新建项目"}</DialogTitle>
                <DialogDescription>{remove ? `将删除「${project?.name}」的归属关系和全部项目记忆。画布、对话和资产文件夹将保留。` : "项目保存在当前设备。使用 Agent 时，相关记忆和检索片段将发送给所选模型。"}</DialogDescription>
            </DialogHeader>
            <form className="space-y-4 text-sm" onSubmit={async event => {
                event.preventDefault();
                if (busy) return;
                const data = new FormData(event.currentTarget);
                setBusy(true);
                try {
                    if (remove && project) {
                        await deleteProject(project.id);
                        if (match?.params.id === project.id) navigate("/projects", { replace: true });
                    } else {
                        const saved = await saveProject({ ...(project && { id: project.id }), name: String(data.get("name")), description: String(data.get("description")).trim(),
                            memory: data.has("memory"), autoRecord: data.has("autoRecord"), searchHistory: data.has("searchHistory") });
                        if (!project) {
                            if (created) created(saved.id);
                            else navigate(`/projects/${saved.id}`);
                        }
                    }
                    close();
                } catch { toast.error("项目未保存，请检查名称及存储后重试"); }
                finally { setBusy(false); }
            }}>
                {!remove && <>
                    <Input name="name" aria-label="项目名称" autoFocus required pattern=".*\S.*" defaultValue={project?.name ?? initialName} placeholder="项目名称" />
                    <textarea className="w-full resize-y rounded-lg border bg-transparent p-3" name="description" aria-label="项目说明" placeholder="项目说明（可选）" defaultValue={project?.description} />
                    {!project && <p className="text-xs text-muted-foreground">自动创建同名资产文件夹</p>}
                    {([["memory", "共享项目记忆"], ["autoRecord", "自动记录记忆"], ["searchHistory", "允许 Agent 检索项目历史"]] as const).map(([key, label]) => <label key={key} className="flex items-center gap-2"><input type="checkbox" name={key} defaultChecked={project?.[key] ?? true} />{label}</label>)}
                </>}
                <DialogFooter><Button type="button" variant="ghost" disabled={busy} onClick={close}>取消</Button><Button type="submit" disabled={busy} variant={remove ? "destructive" : "default"}>{remove ? "确认删除" : project ? "保存" : "创建项目"}</Button></DialogFooter>
            </form>
        </DialogContent>
    </Dialog>;
}

export function ProjectMenu({ project, sidebar }: { project: CreativeProject; sidebar?: boolean }) {
    const [dialog, setDialog] = useState<"edit" | "remove">();
    const toggle = (key: "pinned" | "archived") => void saveProject({ id: project.id, [key]: !project[key] }).catch(() => toast.error("项目未保存，请重试"));
    const item = "cursor-pointer rounded px-3 py-2 text-sm outline-none data-highlighted:bg-accent";
    return <>
        <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><Button size="icon-xs" variant="ghost" aria-label={`管理项目 ${project.name}`}><Ellipsis /></Button></DropdownMenu.Trigger>
            <DropdownMenu.Portal><DropdownMenu.Content align="end" className="z-[1100] min-w-36 rounded-xl border bg-popover p-1 text-popover-foreground shadow-md">
                {sidebar && <DropdownMenu.Item asChild className={item + " block"}><Link to={`/projects/${project.id}`}>打开项目工作台</Link></DropdownMenu.Item>}
                <DropdownMenu.Item className={item} onSelect={() => setDialog("edit")}>项目设置</DropdownMenu.Item>
                <DropdownMenu.Item className={item} onSelect={() => toggle("pinned")}>{project.pinned ? "取消置顶" : "置顶"}</DropdownMenu.Item>
                <DropdownMenu.Item className={item} onSelect={() => toggle("archived")}>{project.archived ? "恢复项目" : "归档"}</DropdownMenu.Item>
                <DropdownMenu.Item className={item + " text-destructive"} onSelect={() => setDialog("remove")}>删除项目</DropdownMenu.Item>
            </DropdownMenu.Content></DropdownMenu.Portal>
        </DropdownMenu.Root>
        {dialog && <ProjectDialog project={project} remove={dialog === "remove"} close={() => setDialog(undefined)} />}
    </>;
}

function ProjectFolder({ project, current, children }: { project: CreativeProject; current: boolean; children: (id: string) => ReactNode }) {
    const [open, setOpen] = useState(false);
    const Icon = open ? FolderOpen : Folder;
    const { id, name } = project;
    return <div>
        <div className="group flex items-center rounded-md pr-1 hover:bg-foreground/5 has-[[aria-current]]:bg-foreground/5">
            <button type="button" className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2"
                aria-expanded={open} aria-current={current ? "page" : undefined} title={name} onClick={() => setOpen(value => !value)}>
                <Icon className="size-4 shrink-0" /><span className="truncate">{name}</span>
                {project.pinned && <Pin className="size-3 shrink-0 text-muted-foreground" />}
            </button>
            <div className="flex shrink-0 items-center text-muted-foreground any-pointer-fine:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 has-[[data-state=open]]:opacity-100">
                <ProjectMenu project={project} sidebar />
                <Button size="icon-xs" variant="ghost" asChild>
                    <Link to={`/create?project=${id}`} aria-label={`在「${name}」新建对话`} title="新建对话"><SquarePen /></Link>
                </Button>
            </div>
        </div>
        {open && <div role="group" aria-label={`${name}的创作对话和画布`} className="space-y-0.5 pl-4">{children(id)}</div>}
    </div>;
}

export function ProjectSidebar({ children }: { children: (id: string) => ReactNode }) {
    const [create, setCreate] = useState(false);
    const id = useMatch("/projects/:id")?.params.id;
    const projects = useCreativeProjects(s => s.projects);
    const error = useCreativeProjects(s => s.error);
    return <section className="mt-4 text-sm">
        <div className="flex h-8 items-center justify-between px-2 text-muted-foreground">
            <h2 className="mr-auto text-[11px] font-medium tracking-wide">项目</h2>
            <Link className="rounded px-1.5 py-0.5 text-[11px] hover:bg-foreground/5 hover:text-foreground" aria-label="查看全部项目" to="/projects">全部</Link>
            <Button size="icon-xs" variant="ghost" aria-label="新建项目" onClick={() => setCreate(true)}><Plus /></Button>
        </div>
        {error && <button onClick={() => void loadProjects().catch(() => {})}>读取失败，重试</button>}
        {projects.filter(p => !p.archived).map(p => <ProjectFolder key={p.id} project={p} current={id === p.id}>{children}</ProjectFolder>)}
        {create && <ProjectDialog close={() => setCreate(false)} />}
    </section>;
}
