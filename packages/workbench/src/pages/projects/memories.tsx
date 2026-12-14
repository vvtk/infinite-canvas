import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { History, Lock, LockOpen, Pencil, Pin, Plus, Trash2 } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import type { ProjectMemory } from "@infinite-canvas/shared/creative-project";
import { changeMemory, readMemories, sourcePath } from "@workbench/services/projects/memory";

export function Memories({ id, items, overview, sources }: { id: string; items: ProjectMemory[]; overview: boolean; sources: Set<string> }) {
    const [edit, setEdit] = useState<ProjectMemory | null>();
    const [history, setHistory] = useState<{ item: ProjectMemory; rows: ProjectMemory[] }>();
    const [busy, setBusy] = useState(false);
    async function save(item: ProjectMemory | undefined, patch: Parameters<typeof changeMemory>[2]) {
        setBusy(true);
        try {
            await changeMemory(id, item, patch);
            setEdit(undefined);
            setHistory(undefined);
        } catch { toast.error("记忆未保存，请刷新后重试"); }
        finally { setBusy(false); }
    }
    return <div className="space-y-2">
        {!overview && <Button size="sm" variant="outline" onClick={() => setEdit(null)}><Plus />添加记忆</Button>}
        {!items.length && <p className="py-2 text-sm text-muted-foreground">暂无记忆</p>}
        {items.map(item => {
            const path = sourcePath(item.source);
            return <article key={item.id} className="flex flex-wrap items-start gap-2 border-b py-3 text-sm last:border-0">
                <div className="min-w-48 flex-1 space-y-1 break-words">
                    <h3 className="font-medium">{item.pinned && <Pin className="mr-1 inline size-3" />}{item.title} <span className="text-xs text-muted-foreground">{item.category}</span></h3>
                    <p className="whitespace-pre-wrap text-muted-foreground">{item.content}</p>
                    {!overview && <p className="text-xs text-muted-foreground">{sources.has(path) ? <Link className="underline" to={path}>{item.source.agent} · 查看来源</Link> : item.source.agent + (path ? " · 来源已失效" : "")}　{new Date(item.updatedAt).toLocaleString()}</p>}
                </div>
                {!overview && <div className="flex">
                    <Button size="icon-xs" variant="ghost" title="置顶" aria-pressed={item.pinned} disabled={busy} onClick={() => void save(item, { pinned: !item.pinned })}><Pin /></Button>
                    <Button size="icon-xs" variant="ghost" title={item.locked ? "解锁" : "锁定，禁止 Agent 修改"} disabled={busy} onClick={() => void save(item, { locked: !item.locked })}>{item.locked ? <Lock /> : <LockOpen />}</Button>
                    <Button size="icon-xs" variant="ghost" title="编辑" onClick={() => setEdit(item)}><Pencil /></Button>
                    <Button size="icon-xs" variant="ghost" title="历史版本" onClick={() => void readMemories(id, item.id).then(rows => setHistory({ item, rows })).catch(() => toast.error("无法读取历史版本"))}><History /></Button>
                    <Button size="icon-xs" variant="ghost" title="删除" disabled={busy} onClick={() => { if (window.confirm("删除这条记忆及全部历史版本？")) void save(item, null); }}><Trash2 /></Button>
                </div>}
            </article>;
        })}
        {edit !== undefined && <Dialog open onOpenChange={open => { if (!open) setEdit(undefined); }}><DialogContent>
            <DialogHeader><DialogTitle>{edit ? "编辑记忆" : "添加记忆"}</DialogTitle><DialogDescription>同一项目的 Agent 可以使用这条记忆，请勿填写密码或密钥。</DialogDescription></DialogHeader>
            <form className="space-y-3" onSubmit={event => {
                event.preventDefault();
                const data = new FormData(event.currentTarget);
                void save(edit ?? undefined, { title: String(data.get("title")), category: String(data.get("category")), content: String(data.get("content")), locked: data.has("locked"), source: { agent: "手动编辑" } });
            }}>
                <Input required name="title" placeholder="标题" defaultValue={edit?.title} />
                <Input required name="category" placeholder="分类" defaultValue={edit?.category ?? "创作规范"} />
                <textarea required name="content" className="min-h-28 w-full rounded-lg border bg-transparent p-3 text-sm" defaultValue={edit?.content} placeholder="记忆内容" />
                <label className="flex gap-2 text-sm"><input type="checkbox" name="locked" defaultChecked={edit?.locked ?? true} />锁定，禁止 Agent 修改</label>
                <Button type="submit" disabled={busy}>保存</Button>
            </form>
        </DialogContent></Dialog>}
        {history && <Dialog open onOpenChange={open => { if (!open) setHistory(undefined); }}><DialogContent className="max-h-[80dvh] overflow-y-auto">
            <DialogHeader><DialogTitle>历史版本</DialogTitle><DialogDescription>{history.rows.length ? "恢复后仍可查看之前的版本" : "暂无历史版本"}</DialogDescription></DialogHeader>
            {history.rows.map(row => <div key={row.updatedAt} className="space-y-2 text-sm"><p>{row.title} · {new Date(row.updatedAt).toLocaleString()}</p><p>{row.content}</p><Button disabled={busy} variant="outline" onClick={() => void save(history.item, row)}>恢复此版本</Button></div>)}
        </DialogContent></Dialog>}
    </div>;
}
