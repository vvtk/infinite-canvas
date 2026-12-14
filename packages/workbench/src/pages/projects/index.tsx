import { useState } from "react";
import { Folder, Plus } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { ProjectDialog, ProjectMenu } from "@workbench/components/layout/creative-projects";
import { loadProjects, useCreativeProjects } from "@workbench/stores/use-creative-project-store";

export default function ProjectsPage() {
    const { id } = useParams();
    const { projects, ready, error } = useCreativeProjects();
    const [query, setQuery] = useState("");
    const [archived, setArchived] = useState(false);
    const [create, setCreate] = useState(false);
    const project = projects.find(p => p.id === id);
    const visible = projects.filter(p => p.archived === archived && p.name.toLowerCase().includes(query.trim().toLowerCase()));
    return <main className="h-full overflow-auto"><div className="mx-auto max-w-6xl space-y-7 px-5 py-9 sm:px-10">
        {error ? <Button onClick={() => void loadProjects().catch(() => {})}>读取失败，重试</Button> : !ready ? "加载中…" : id ? project ? <div className="flex items-center gap-2"><h1 className="text-2xl font-semibold">{project.name}</h1><ProjectMenu project={project} /></div> : <Link to="/projects">项目不存在，返回全部项目</Link> : <>
            <div className="flex items-center justify-between"><h1 className="text-2xl font-semibold">我的项目</h1><Button onClick={() => setCreate(true)}><Plus />新建项目</Button></div>
            <div className="flex flex-wrap items-center gap-2">
                {[false, true].map(value => <Button key={String(value)} variant={archived === value ? "secondary" : "ghost"} onClick={() => setArchived(value)}>{value ? "已归档" : "全部项目"}</Button>)}
                <Input className="ml-auto max-w-xs" placeholder="搜索项目" aria-label="搜索项目" value={query} onChange={e => setQuery(e.target.value)} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {visible.map(p => <div key={p.id} className="flex items-start rounded-2xl bg-muted/50 p-4 hover:bg-muted">
                    <Link className="min-w-0 flex-1" to={`/projects/${p.id}`}><Folder className="mb-6 size-7 stroke-[1.4]" /><h2 className="truncate font-medium">{p.name}</h2><p className="truncate text-sm text-muted-foreground">{p.description || new Date(p.updatedAt).toLocaleDateString()}</p></Link>
                    <ProjectMenu project={p} />
                </div>)}
                {!visible.length && <p className="text-sm text-muted-foreground">暂无匹配的项目</p>}
            </div>
            {create && <ProjectDialog initialName={query} close={() => setCreate(false)} />}
        </>}
    </div></main>;
}
