import {useRef,useState} from "react";
import {toast} from "sonner";
import {adminRequest,type PromptSourceRecord} from "../../services/cloud/admin";
import {Button,Field,Input,Status,useAction,useCloudQuery} from "./ui";
export function SourcesPage(){
    const query=useCloudQuery<{items:PromptSourceRecord[]}>("/admin/prompt-sources");
    const {busy,run}=useAction(query.refresh);
    const [editing,setEditing]=useState<PromptSourceRecord|null|undefined>();
    const dragging=useRef<{id:string;ids:string[]}|null>(null);
    const items=query.data?.items||[];
    const move=(id:string,target:string,after=false,expectedIds=items.map(x=>x.id))=>{
        if(id===target||busy||query.loading)return;
        const orderedIds=expectedIds.filter(x=>x!==id),index=orderedIds.indexOf(target);
        if(index<0)return;orderedIds.splice(index+(after?1:0),0,id);
        void run(()=>adminRequest("/prompt-sources/order",{expectedIds,orderedIds},"PUT"));
    };
    const sync=(id?:string)=>run(async()=>{
        const result=await adminRequest<{status?:string;error?:string;results?:{status:string;error?:string}[]}>(id?`/prompt-sources/${encodeURIComponent(id)}/sync`:"/prompt-sources/sync",{});
        const results=result.results||[result];
        if(results.some(x=>x.status==="error"))throw new Error(results.map(x=>x.error).filter(Boolean).join("；")||"部分来源同步失败，保留上次成功内容");
        if(results.some(x=>x.status==="running"))toast.info("同步正在进行，请稍后刷新");
    });
    return <section className="space-y-4"><h1>提示词来源与同步</h1><p>拖动排序，或聚焦排序手柄后按上下方向键。同步失败保留上次成功内容。</p><div className="flex gap-2"><Button disabled={busy} onClick={()=>setEditing(null)}>新增来源</Button><Button disabled={busy} onClick={()=>void sync()}>全部同步</Button><Button variant="outline" onClick={query.refresh}>刷新</Button></div><Status {...query}/>
        {editing!==undefined?<form key={editing?.id||"new"} className="space-y-3 rounded-xl border border-border p-4" onSubmit={e=>{e.preventDefault();const values=new FormData(e.currentTarget);void run(async()=>{await adminRequest(editing?`/prompt-sources/${encodeURIComponent(editing.id)}`:"/prompt-sources",{name:values.get("name"),url:values.get("url"),homepage:values.get("homepage"),enabled:values.has("enabled"),...(editing?{revision:Number(editing.revision)}:{})},editing?"PATCH":"POST");setEditing(undefined);});}}><fieldset disabled={busy} className="space-y-3">{[["name","名称"],["url","JSON 地址"],["homepage","来源主页"]].map(([key,label])=><Field key={key} label={label}><Input name={key} required={key!=="homepage"} type={key==="name"?"text":"url"} defaultValue={editing?.[key as "name"|"url"|"homepage"]||""}/></Field>)}<label><input type="checkbox" name="enabled" defaultChecked={editing?.enabled??true}/> 启用</label><p>JSON 顶层为数组，条目须有稳定的 id、title、prompt。</p><div className="flex gap-2"><Button>保存</Button><Button type="button" variant="outline" onClick={()=>setEditing(undefined)}>取消</Button></div></fieldset></form>:null}
        {items.map((source,index)=><article key={source.id} className="flex flex-wrap items-center gap-3 border-b border-border py-3" onDragOver={e=>{if(dragging.current&&!busy)e.preventDefault();}} onDrop={e=>{e.preventDefault();const drag=dragging.current;dragging.current=null;if(drag)move(drag.id,source.id,e.clientY>e.currentTarget.getBoundingClientRect().top+e.currentTarget.offsetHeight/2,drag.ids);}}>
            <Button variant="outline" aria-label={`调整 ${source.name} 顺序`} aria-disabled={busy||query.loading} draggable={!busy&&!query.loading} onDragStart={()=>{dragging.current={id:source.id,ids:items.map(x=>x.id)};}} onDragEnd={()=>{dragging.current=null;}} onKeyDown={e=>{if(e.key!=="ArrowUp"&&e.key!=="ArrowDown")return;e.preventDefault();const down=e.key==="ArrowDown",target=items[index+(down?1:-1)];if(target)move(source.id,target.id,down);}}>排序</Button>
            <div className="min-w-48 flex-1"><h2>{source.name} · {source.enabled?"启用":"停用"} · {source.count} 条</h2><p className="break-all text-sm">{source.url}</p><p className="text-sm">最近成功：{source.last_success_at||"尚未同步"}</p>{source.last_error?<p role="alert" className="text-destructive">{source.last_error}</p>:null}</div>
            <Button disabled={busy} onClick={()=>setEditing(source)}>编辑</Button><Button disabled={busy} onClick={()=>void sync(source.id)}>同步</Button><Button disabled={busy} variant="destructive" onClick={()=>{if(confirm(`删除来源「${source.name}」？其内容将不再公开展示。`))void run(()=>adminRequest(`/prompt-sources/${encodeURIComponent(source.id)}`,undefined,"DELETE"));}}>删除</Button>
        </article>)}
    </section>;
}
