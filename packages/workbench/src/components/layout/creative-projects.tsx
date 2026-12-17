import { projectDirectories } from "@workbench/services/agent/directories";
import { useAgentEngine } from "@workbench/stores/use-agent-engine";
import { useCanvasProjectActions } from "@workbench/hooks/use-canvas-project-actions";
import { storage } from "@workbench/services/storage/runtime";
import { useState, type ReactNode } from "react";
import { Link, useMatch, useNavigate } from "react-router-dom";
import { Ellipsis, Folder, FolderOpen, Pin, SquarePen } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import type { CreativeProject } from "@infinite-canvas/shared/creative-project";
import { deleteProject, saveProject } from "@workbench/stores/use-creative-project-store";

export function ProjectDialog({ project, initialName, close, created, remove }: {
    project?: CreativeProject; initialName?: string; close: () => void; created?: (id: string) => void; remove?: boolean;
}) {
    const [busy, setBusy] = useState(false);
    const navigate = useNavigate();
    const parent = useAgentEngine(state => state.status?.parent);
    const [folder, setFolder] = useState<string>();
    const [name, setName] = useState(initialName || "");
    const [existing, setExisting] = useState(false);
    const choose = async () => {
        const selected = await window.canvasDesktop?.selectFolder();
        if (!selected) return;
        try {
            const { project } = await projectDirectories.request("inspect", undefined, selected);
            setExisting(!!project);
            setFolder(selected);
        } catch (error) { toast.error((error as Error).message); }
    };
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
                    if (existing) {
                        await projectDirectories.open("import", undefined, folder);
                        return;
                    }
                    if (remove && project) {
                        await deleteProject(project.id);
                        if (match?.params.id === project.id) navigate("/projects", { replace: true });
                    } else {
                        const saved = await saveProject({ ...(project && { id: project.id }), name: String(data.get("name")), description: String(data.get("description")).trim(),
                            memory: data.has("memory"), autoRecord: data.has("autoRecord"), searchHistory: data.has("searchHistory") });
                        if (!project) {
                            if (storage.kind === "server") {
                                try { await projectDirectories.request(folder ? "change" : "ensure", saved.id, folder); }
                                catch (error) {
                                    toast.error(`项目已保存，目录创建失败。${(error as Error).message}`);
                                    close();
                                    return;
                                }
                            }
                            if (created) created(saved.id);
                            else navigate(`/projects/${saved.id}`);
                        }
                    }
                    close();
                } catch { toast.error("项目未保存，请检查名称及存储后重试"); }
                finally { setBusy(false); }
            }}>
                {!remove && <>
                    <Input name="name" aria-label="项目名称" autoFocus disabled={existing} onChange={event => setName(event.target.value)} required pattern=".*\S.*" defaultValue={project?.name ?? initialName} placeholder="项目名称" />
                    <textarea className="w-full resize-y rounded-lg border bg-transparent p-3" name="description" aria-label="项目说明" placeholder="项目说明（可选）" defaultValue={project?.description} />
                    {!project && storage.kind === "server" && <div className="space-y-1.5">
                        <div className="flex items-center justify-between"><span>项目目录</span>
                            {window.canvasDesktop && <Button type="button" size="sm" variant="outline" onClick={choose}><FolderOpen />选择</Button>}
                        </div>
                        <p className="break-all text-xs text-muted-foreground">{folder || (parent ? `${parent}${parent.includes("\\") ? "\\" : "/"}${name.trim().replace(/[<>:"/\\|?*]/g, "_") || "项目名称"}` : "自动创建项目文件夹")}</p>
                        {existing && <p role="status">此文件夹已有项目，请直接打开。</p>}
                        {folder && <Button type="button" variant="ghost" size="xs" onClick={() => { setFolder(undefined); setExisting(false); }}>改为自动创建</Button>}
                    </div>}
                    {!project && <p className="text-xs text-muted-foreground">自动创建同名资产文件夹</p>}
                    {([["memory", "共享项目记忆"], ["autoRecord", "自动记录记忆"], ["searchHistory", "允许 Agent 检索项目历史"]] as const).map(([key, label]) => <label key={key} className="flex items-center gap-2"><input type="checkbox" name={key} defaultChecked={project?.[key] ?? true} />{label}</label>)}
                </>}
                <DialogFooter><Button type="button" variant="ghost" disabled={busy} onClick={close}>取消</Button><Button type="submit" disabled={busy} variant={remove ? "destructive" : "default"}>{existing ? "打开项目" : remove ? "确认删除" : project ? "保存" : "创建项目"}</Button></DialogFooter>
            </form>
        </DialogContent>
    </Dialog>;
}

export function ProjectMenu({ project, sidebar }: { project: CreativeProject; sidebar?: boolean }) {
    const { createProject, creating } = useCanvasProjectActions(`project-menu:${project.id}`);
    const navigate = useNavigate();
    const [dialog, setDialog] = useState<"edit" | "remove">();
    const toggle = (key: "pinned" | "archived") => void saveProject({ id: project.id, [key]: !project[key] }).catch(() => toast.error("项目未保存，请重试"));
    const item = "cursor-pointer rounded px-3 py-2 text-sm outline-none data-highlighted:bg-accent";
    return <>
        <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild><Button size="icon-xs" variant="ghost" aria-label={`管理项目 ${project.name}`}><Ellipsis /></Button></DropdownMenu.Trigger>
            <DropdownMenu.Portal><DropdownMenu.Content align="end" className="z-[1100] min-w-36 rounded-xl border bg-popover p-1 text-popover-foreground shadow-md">
                {sidebar && <DropdownMenu.Item asChild className={item + " block"}><Link to={`/projects/${project.id}`}>打开项目工作台</Link></DropdownMenu.Item>}
                <DropdownMenu.Item asChild className={item + " block"}><Link to={`/create?project=${project.id}`}>新建对话</Link></DropdownMenu.Item>
                <DropdownMenu.Item className={item} disabled={creating} onSelect={async () => {
                    const id = await createProject(project.name, project.id);
                    if (id) navigate(`/canvas/${id}`);
                }}>新建画布</DropdownMenu.Item>
                <DropdownMenu.Separator className="my-1 border-t" />
                {storage.kind === "server" && <DropdownMenu.Item className={item} onSelect={() => void projectDirectories.open("open", project.id)}>打开项目文件夹</DropdownMenu.Item>}
                <DropdownMenu.Item className={item} onSelect={() => setDialog("edit")}>项目设置</DropdownMenu.Item>
                {window.canvasDesktop && <>
                    <DropdownMenu.Item className={item} onSelect={() => void projectDirectories.open("change", project.id)}>更改项目目录</DropdownMenu.Item>
                    <DropdownMenu.Item className={item} onSelect={() => void projectDirectories.open("relocate", project.id)}>重新定位</DropdownMenu.Item>
                </>}
                <DropdownMenu.Separator className="my-1 border-t" />
                <DropdownMenu.Item className={item} onSelect={() => toggle("pinned")}>{project.pinned ? "取消置顶" : "置顶"}</DropdownMenu.Item>
                <DropdownMenu.Item className={item} onSelect={() => toggle("archived")}>{project.archived ? "恢复项目" : "归档"}</DropdownMenu.Item>
                <DropdownMenu.Item className={item + " text-destructive"} onSelect={() => setDialog("remove")}>删除项目</DropdownMenu.Item>
            </DropdownMenu.Content></DropdownMenu.Portal>
        </DropdownMenu.Root>
        {dialog && <ProjectDialog project={project} remove={dialog === "remove"} close={() => setDialog(undefined)} />}
    </>;
}

export function ProjectFolder({ project, current, children }: { project: CreativeProject; current: boolean; children: (id: string) => ReactNode }) {
    const [open, setOpen] = useState(false);
    const Icon = open ? FolderOpen : Folder;
    const { id, name } = project;
    return <div className="text-sm">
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
