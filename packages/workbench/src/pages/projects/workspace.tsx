import { nodeConversations, type Conversation } from "@workbench/services/projects/history";
import type { CreativeProject, ProjectMemory } from "@infinite-canvas/shared/creative-project";
import { readMemories, useMemoryVersion } from "@workbench/services/projects/memory";
import { Memories } from "./memories";
import { saveMediaAsset } from "@workbench/services/asset-upload";
import { folderPath } from "@workbench/lib/asset-folders";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { ProjectPicker } from "@workbench/components/layout/project-picker";
import { useCanvasProjectActions } from "@workbench/hooks/use-canvas-project-actions";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Upload, FolderPlus, Plus, FolderInput, ChevronRight, Folder, MessageSquare, Settings2 } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { ImageThumbnail } from "@workbench/components/image-thumbnail";
import { ProjectDialog, ProjectMenu } from "@workbench/components/layout/creative-projects";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { useAgentChatStore } from "@workbench/stores/use-agent-chat-store";
import { useCreateSessionStore } from "@workbench/stores/use-create-session-store";
import { assignProject, ownerOf, saveProject, useCreativeProjects, useProjectRuns } from "@workbench/stores/use-creative-project-store";
import { flushAssetWrites, useAssetStore } from "@workbench/stores/use-asset-store";
import { linkExisting, projectAssets } from "@workbench/services/projects/assets";

const tabs = { overview: "概览", canvases: "画布", conversations: "对话", assets: "资产", memory: "项目记忆" };
export function ProjectWorkspace({ project }: { project: CreativeProject }) {
    const [params] = useSearchParams();
    const tab = params.get("tab") || "overview";
    const overview = tab === "overview";
    const [settings, setSettings] = useState(false);
    const [query, setQuery] = useState("");
    const { id } = project;
    const [memories, setMemories] = useState<ProjectMemory[]>([]);
    const version = useMemoryVersion();
    useEffect(() => {
        let active = true;
        void readMemories(id).then(rows => { if (active) setMemories(rows); }).catch(() => toast.error("项目记忆读取失败"));
        return () => { active = false; };
    }, [id, version]);
    const upload = useRef<HTMLInputElement>(null);
    const [linking, setLinking] = useState(false);
    const [saving, setSaving] = useState(false);
    const [adding, setAdding] = useState(false);
    const [filter, setFilter] = useState("");
    const navigate = useNavigate();
    const { createProject, creating, scope } = useCanvasProjectActions(`creative:${id}`);
    const running = useProjectRuns();
    const members = useCreativeProjects(s => s.members);
    const canvases = useCanvasStore(s => s.projects);
    const sessions = useCreateSessionStore(s => s.sessions);
    const threads = useAgentChatStore(s => s.threads);
    const folders = useAssetStore(s => s.folders);
    const assets = useAssetStore(s => s.assets);
    useEffect(() => { void useCreateSessionStore.getState().load(); }, []);
    useEffect(() => setQuery(""), [tab]);
    const matches = (title: string) => title.toLowerCase().includes(query.trim().toLowerCase());
    const boards = canvases.filter(c => members[`canvas:${c.id}`]?.creativeProjectId === id);
    const names = new Map(boards.map(c => [c.id, c.title]));
    const [pluginThreads, setPluginThreads] = useState<Conversation[]>([]);
    useEffect(() => {
        let active = true;
        setPluginThreads([]);
        void nodeConversations(id).then(rows => {
            if (active) setPluginThreads(rows.map(({ text, ...row }) => row));
        }).catch(() => { if (active) toast.error("插件对话读取失败，请重新打开项目"); });
        return () => { active = false; };
    }, [id, members, canvases]);
    const conversations = [
        ...pluginThreads,
        ...sessions.filter(s => members[`session:${s.id}`]?.creativeProjectId === id).map(s => ({ ...s, sessionId: s.id, source: "创作", to: `/create?session=${encodeURIComponent(s.id)}` })),
        ...threads.filter(t => names.has(t.projectId)).map(t => ({ sessionId: "", title: t.title, updatedAt: Date.parse(t.updatedAt), source: `画布助手 · ${names.get(t.projectId)}`, to: `/canvas/${t.projectId}?thread=${encodeURIComponent(t.id)}` })),
    ].sort((a, b) => b.updatedAt - a.updatedAt);
    const candidates = [
        ...canvases.map(c => ({ key: `canvas:${c.id}` as const, title: c.title, type: "画布" })),
        ...sessions.map(s => ({ key: `session:${s.id}` as const, title: s.title, type: "对话" })),
    ].filter(c => members[c.key]?.creativeProjectId !== id && c.title.toLowerCase().includes(filter.trim().toLowerCase()));
    const roots = [project.defaultFolder, ...project.folders];
    const visibleAssets = useMemo(() => projectAssets(project, folders, assets, members), [project, folders, assets, members]);
    function section(key: keyof typeof tabs, content: ReactNode) {
        if (!overview && tab !== key) return null;
        return <section className="space-y-3">
            <div className="flex items-center justify-between"><h2 className="font-medium">{key === "conversations" && overview ? "最近对话" : key === "assets" ? "资产文件夹" : tabs[key]}</h2>
                {overview && <Link to={`?tab=${key}`} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">查看全部<ChevronRight className="size-3" /></Link>}
            </div>{content}
        </section>;
    }
    const empty = <p className="py-3 text-sm text-muted-foreground">{query ? "无匹配结果" : "暂无内容"}</p>;
    const displayBoards = boards.filter(c => matches(c.title));
    const rows = conversations.filter(c => matches(c.title + c.source));
    return <>
        <header className="space-y-3">
            <div className="flex flex-wrap items-center gap-2"><h1 className="mr-auto min-w-0 max-w-full truncate text-2xl font-semibold" title={project.name}>{project.name}</h1>
                <Button variant="ghost" onClick={() => setSettings(true)}><Settings2 />项目设置</Button><ProjectMenu project={project} /></div>
            {project.description && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{project.description}</p>}
            <p className="text-sm text-muted-foreground">{boards.length} 个画布　{conversations.length} 条对话　{visibleAssets.length} 个资产　{memories.length} 条记忆</p>
        </header>
        {settings && <ProjectDialog project={project} close={() => setSettings(false)} />}
        {!project.archived && <div className="flex flex-wrap items-center gap-2">
            <Button disabled={creating || !scope} onClick={async () => {
                const canvas = await createProject(`${project.name} ${boards.length + 1}`);
                if (!canvas) return;
                try {
                    await assignProject(`canvas:${canvas}`, id);
                    if (!scope?.signal.aborted) navigate(`/canvas/${canvas}`);
                } catch { toast.error("画布已创建，归入项目失败，请从已有内容添加"); }
            }}><Plus />新建画布</Button>
            <Button variant="outline" asChild><Link to={`/create?project=${id}`}><Plus />新建对话</Link></Button>
            <Button variant="ghost" disabled={saving} onClick={() => upload.current?.click()}><Upload />上传资产</Button>
            <input ref={upload} hidden type="file" multiple accept="image/*,video/*,audio/*" onChange={async e => {
                const files = Array.from(e.currentTarget.files ?? []);
                e.currentTarget.value = "";
                setSaving(true);
                try {
                    for (const file of files) {
                        const kind = file.type.split("/")[0];
                        if (kind !== "image" && kind !== "audio" && kind !== "video") throw new Error("不支持的资产类型");
                        const asset = await saveMediaAsset(file, kind, { title: file.name, folderId: project.defaultFolder, source: "项目上传" }, scope?.signal);
                        await flushAssetWrites();
                        await linkExisting(project, asset);
                    }
                    toast.success("已添加到项目资产");
                } catch { toast.error("资产未全部添加，请检查后重试"); }
                finally { setSaving(false); }
            }} />
            <Button variant="ghost" onClick={() => setLinking(true)}><FolderPlus />关联文件夹</Button>
            <Button variant="ghost" onClick={() => { setFilter(""); setAdding(true); }}><FolderInput />添加已有内容</Button>
        </div>}
        <Dialog open={linking} onOpenChange={setLinking}><DialogContent>
            <DialogHeader><DialogTitle>关联资产文件夹</DialogTitle><DialogDescription>项目 Agent 可以搜索关联文件夹及子目录。解除关联不会删除文件。</DialogDescription></DialogHeader>
            <form className="space-y-4" onSubmit={async e => {
                e.preventDefault();
                const linked = new FormData(e.currentTarget).getAll("folder").map(String);
                setSaving(true);
                try { await saveProject({ id, folders: linked }); setLinking(false); }
                catch { toast.error("关联保存失败，请重试"); }
                finally { setSaving(false); }
            }}>
                <div className="max-h-[50dvh] overflow-auto">{folders.map(f => <label key={f.id} className="flex gap-2 rounded p-2 text-sm hover:bg-muted"><input type="checkbox" name="folder" value={f.id} defaultChecked={roots.includes(f.id)} disabled={f.id === project.defaultFolder} />{folderPath(folders, f.id).map(parent => parent.name).join(" / ")}</label>)}</div>
                <Button disabled={saving} type="submit">保存关联</Button>
            </form>
        </DialogContent></Dialog>
        <Dialog open={adding} onOpenChange={setAdding}><DialogContent>
            <DialogHeader><DialogTitle>添加已有内容</DialogTitle><DialogDescription>选择画布或完整对话，已有归属的内容将从原项目移入。</DialogDescription></DialogHeader>
            <Input autoFocus value={filter} onChange={e => setFilter(e.target.value)} placeholder="搜索画布和对话" />
            <div className="max-h-[50dvh] overflow-y-auto">{candidates.map(item => <button key={item.key} disabled={Boolean(running[item.key])} className="flex w-full items-center gap-3 rounded-lg p-2 text-sm hover:bg-muted disabled:opacity-50" onClick={async () => {
                const old = ownerOf(item.key);
                if (old && !window.confirm(`将「${item.title}」及其全部历史从「${old.name}」移动到「${project.name}」？原项目记忆和资产不变。`)) return;
                try { await assignProject(item.key, id); setAdding(false); }
                catch { toast.error("添加失败，请重试"); }
            }}><span className="text-muted-foreground">{item.type}</span><span className="flex-1 truncate text-left">{item.title}</span><span className="max-w-32 truncate">{ownerOf(item.key)?.name}</span><Plus className="size-4" /></button>)}{!candidates.length && empty}</div>
        </DialogContent></Dialog>
        <nav className="flex gap-5 overflow-x-auto border-b text-sm">{Object.entries(tabs).map(([key, label]) => <Link key={key} to={`?tab=${key}`} aria-current={tab === key ? "page" : undefined} className="shrink-0 border-b-2 border-transparent pb-3 text-muted-foreground hover:text-foreground aria-[current]:border-foreground aria-[current]:text-foreground">{label}</Link>)}</nav>
        {!overview && <Input placeholder="搜索当前分类" aria-label="搜索当前分类" className="max-w-sm" value={query} onChange={e => setQuery(e.target.value)} />}
        {section("canvases", displayBoards.length ? <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{displayBoards.map(board => {
            const key = board.nodes.find(n => n.metadata?.storageKey && n.type === "image")?.metadata?.storageKey;
            return <div key={board.id} className="relative min-w-0"><Link to={`/canvas/${board.id}`} className="group block min-w-0 space-y-1">
                <ImageThumbnail className="mb-2 aspect-[16/10] rounded-xl bg-muted transition group-hover:opacity-80" storageKey={key} alt={board.title} />
                <p className="truncate text-sm font-medium">{board.title}</p><p className="text-xs text-muted-foreground">{new Date(board.updatedAt).toLocaleString()}</p>
            </Link><div className="absolute right-1 top-1 rounded-md bg-background/90"><ProjectPicker compact member={`canvas:${board.id}`} /></div></div>;
        })}</div> : empty)}
        {section("assets", <div className="flex flex-wrap gap-3">{folders.filter(f => roots.includes(f.id) && matches(f.name)).map(f => <Link key={f.id} to={`/assets?folder=${encodeURIComponent(f.id)}`} className="flex max-w-full items-center gap-2 rounded-lg bg-muted/60 px-4 py-3 text-sm hover:bg-muted"><Folder className="size-4 shrink-0" /><span className="truncate">{f.name}</span>{f.id === project.defaultFolder && <span className="text-xs text-muted-foreground">默认</span>}</Link>)}</div>)}
        {tab === "assets" && <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{visibleAssets.filter(a => matches(a.title)).map(a => <Link key={a.id} className="truncate rounded-lg bg-muted/50 p-3 text-sm" to={`/assets?folder=${encodeURIComponent(a.folderId ?? "")}`}>
            {a.kind === "image" && <ImageThumbnail storageKey={a.data.storageKey} alt={a.title} className="mb-2 aspect-video rounded-lg" />}{a.title}
        </Link>)}</div>}
        {section("conversations", rows.length ? <div>{rows.map(row => <div key={row.to} className="flex items-center"><Link to={row.to} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-3 text-sm hover:bg-muted">
            <MessageSquare className="size-4 shrink-0 text-muted-foreground" /><span className="flex-1 truncate">{row.title || "新对话"}</span><span className="max-w-[42%] truncate text-xs text-muted-foreground">{row.source}</span><time className="hidden text-xs text-muted-foreground sm:block">{new Date(row.updatedAt).toLocaleString()}</time>
        </Link>{row.sessionId && <ProjectPicker compact member={`session:${row.sessionId}`} />}</div>)}</div> : empty)}
        {section("memory", <Memories id={id} items={memories.filter(m => matches(m.title + m.category + m.content))} overview={overview} sources={new Set(conversations.map(row => row.to))} />)}
    </>;
}
