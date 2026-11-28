import {type DragEvent,useLayoutEffect,useRef,useState} from "react";
import {useQuery,useQueryClient} from "@tanstack/react-query";
import {toast as message} from "sonner";
import {Switch} from "@infinite-canvas/plugin-sdk/ui/switch";
import {Badge} from "@infinite-canvas/plugin-sdk/ui/badge";
import {AdminConfirm,AdminDrawer,AdminTable} from "./admin-controls";
import {Button,Field,Input,Status} from "./ui";
import {cloudSessionKey} from "../../services/cloud/runtime";
import {GripVertical,Pencil,Plus,RefreshCw,Trash2} from "lucide-react";
import {adminRequest,type PromptSourceRecord} from "../../services/cloud/admin";

type SourceList = {items:PromptSourceRecord[]};
type DropPosition = "before"|"after";

function getDropPosition(event:DragEvent<HTMLTableRowElement>):DropPosition{
    const bounds=event.currentTarget.getBoundingClientRect();
    return event.clientY<bounds.top+bounds.height/2?"before":"after";
}

export function SourceManager({onChanged}:{onChanged?:()=>void}){
    const client=useQueryClient();
    const queryKey=["admin","prompt-sources",cloudSessionKey()];
    const query=useQuery({queryKey,queryFn:({signal})=>adminRequest<SourceList>("/prompt-sources",undefined,"GET",signal)});
    const [editing,setEditing]=useState<PromptSourceRecord|null|undefined>();
    const [busy,setBusy]=useState("");
    const [removing,setRemoving]=useState<PromptSourceRecord|null>(null);
    const activeAction=useRef("");
    const dragSource=useRef<{id:string;expectedIds:string[]}|null>(null);
    const [dropTarget,setDropTarget]=useState<{id:string;position:DropPosition}|null>(null);
    const handles=useRef(new Map<string,HTMLButtonElement>());
    const restoreFocus=useRef<string|null>(null);
    const items=query.data?.items||[];
    const sortDisabled=!!busy||query.isFetching||items.length<2;

    useLayoutEffect(()=>{
        if(busy||!restoreFocus.current) return;
        const handle=handles.current.get(restoreFocus.current);
        restoreFocus.current=null;
        if(document.activeElement===document.body||document.activeElement===handle) handle?.focus();
    },[busy]);
    const refresh=async()=>{await Promise.all([client.invalidateQueries({queryKey:["admin","prompt-sources"]}),client.invalidateQueries({queryKey:["admin","library","prompts",cloudSessionKey()]}),client.invalidateQueries({queryKey:["prompts"]}),client.invalidateQueries({queryKey:["side-panel-prompts"]}),client.invalidateQueries({queryKey:["library","prompt-sources"]})]);};
    const action=async(key:string,run:()=>Promise<unknown>,refreshOnError=false)=>{
        if(activeAction.current) return false;
        activeAction.current=key;
        setBusy(key);
        try{
            await run();
            await refresh();
            onChanged?.();
            return true;
        }catch(error){
            message.error(error instanceof Error?error.message:"操作失败");
            if(refreshOnError) await refresh();
            return false;
        }finally{
            activeAction.current="";
            setBusy("");
        }
    };
    const reorder=async(expectedIds:string[],id:string,targetId:string,position:DropPosition,viaKeyboard=false)=>{
        if(sortDisabled||activeAction.current||id===targetId) return;
        const orderedIds=expectedIds.filter(sourceId=>sourceId!==id);
        const targetIndex=orderedIds.indexOf(targetId);
        if(targetIndex<0||orderedIds.length!==expectedIds.length-1) return;
        orderedIds.splice(targetIndex+(position==="after"?1:0),0,id);
        if(orderedIds.every((sourceId,index)=>sourceId===expectedIds[index])) return;
        if(viaKeyboard) restoreFocus.current=id;
        const saved=await action("order",async()=>{
            await adminRequest("/prompt-sources/order",{expectedIds,orderedIds},"PUT");
            client.setQueryData<SourceList>(queryKey,current=>{
                const byId=new Map(current?.items.map(source=>[source.id,source]));
                const orderedItems=orderedIds.map(sourceId=>byId.get(sourceId));
                return byId.size===orderedIds.length&&orderedItems.every(source=>source!==undefined)?{items:orderedItems}:current;
            });
        },true);
        if(saved) message.success("来源排序已保存");
    };
    const clearDrag=()=>{
        dragSource.current=null;
        setDropTarget(null);
    };
    const sync=async(id?:string)=>action(id||"all",async()=>{const result=await adminRequest<{status?:string;error?:string;results?:Array<{status:string;error?:string}>}>(id?`/prompt-sources/${id}/sync`:"/prompt-sources/sync",{});const results=result.results||[result];if(results.some(item=>item.status==="error"))message.warning("部分来源同步失败，已保留上次成功数据，请查看状态。");else if(results.some(item=>item.status==="running"))message.info("来源正在同步，请稍后刷新。");else message.success("同步完成");});
    const edit=(source:PromptSourceRecord|null)=>setEditing(source);
    const save=async(form:HTMLFormElement)=>{
        const values=new FormData(form);
        const name=String(values.get("name")??"").trim(),url=String(values.get("url")??"").trim(),homepage=String(values.get("homepage")??"").trim();
        if(!name||!/^https?:\/\//i.test(url)||(homepage&&!/^https?:\/\//i.test(homepage))){message.error("请输入名称和公开 HTTP(S) 地址");return;}
        if(await action("save",()=>adminRequest(editing?`/prompt-sources/${encodeURIComponent(editing.id)}`:"/prompt-sources",{name,url,homepage,enabled:values.has("enabled"),...(editing?{revision:Number(editing.revision)}:{})},editing?"PATCH":"POST")))setEditing(undefined);
    };
    return <section className="space-y-4 rounded-2xl bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="font-semibold">提示词来源</h1><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={!!busy} onClick={()=>void sync()}><RefreshCw/>全部同步</Button><Button disabled={!!busy} onClick={()=>edit(null)}><Plus/>新增来源</Button></div></div>
        <p className="mb-4 text-sm text-muted-foreground">来源配置和同步结果由本站统一保存。定时同步间隔可在系统配置中设置。</p><Status loading={query.isFetching} error={query.error?.message}/>
        <p className="mb-3 text-sm text-muted-foreground">拖动左侧手柄调整顺序，聚焦手柄后也可按 ↑ / ↓ 移动。</p>
        <AdminTable rowKey={source=>source.id} items={items} pagination={false} minWidth="min-w-[670px]"
            onRow={source=>({
                className:dropTarget?.id===source.id?(dropTarget.position==="before"?"[&>td]:shadow-[inset_0_2px_0_var(--primary)]":"[&>td]:shadow-[inset_0_-2px_0_var(--primary)]"):undefined,
                onDragOver:event=>{
                    const dragged=dragSource.current;
                    if(!dragged||sortDisabled||dragged.id===source.id){
                        if(dragged) setDropTarget(null);
                        return;
                    }
                    event.preventDefault();
                    event.dataTransfer.dropEffect="move";
                    const position=getDropPosition(event);
                    setDropTarget(current=>current?.id===source.id&&current.position===position?current:{id:source.id,position});
                },
                onDragLeave:event=>{
                    if(!(event.relatedTarget instanceof Node)||!event.currentTarget.contains(event.relatedTarget)){
                        setDropTarget(current=>current?.id===source.id?null:current);
                    }
                },
                onDrop:event=>{
                    const dragged=dragSource.current;
                    if(!dragged) return;
                    event.preventDefault();
                    clearDrag();
                    void reorder(dragged.expectedIds,dragged.id,source.id,getDropPosition(event));
                },
            })}
            columns={[
            {title:"排序",render:(_,source,index)=><button type="button"
                ref={element=>{if(element) handles.current.set(source.id,element);else handles.current.delete(source.id);}}
                aria-label={`调整「${source.name}」顺序`} aria-disabled={sortDisabled}
                title="拖动排序，或按 ↑ / ↓ 移动" draggable={!sortDisabled}
                className="inline-flex size-8 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 active:cursor-grabbing aria-disabled:cursor-default aria-disabled:opacity-40"
                onDragStart={event=>{
                    if(sortDisabled){event.preventDefault();return;}
                    dragSource.current={id:source.id,expectedIds:items.map(item=>item.id)};
                    event.dataTransfer.effectAllowed="move";
                    event.dataTransfer.setData("text/plain",source.id);
                }}
                onDragEnd={clearDrag}
                onKeyDown={event=>{
                    if(event.key!=="ArrowUp"&&event.key!=="ArrowDown") return;
                    event.preventDefault();
                    const up=event.key==="ArrowUp";
                    const target=items[index+(up?-1:1)];
                    if(target) void reorder(items.map(item=>item.id),source.id,target.id,up?"before":"after",true);
                }}><GripVertical aria-hidden="true" className="size-4"/></button>},
            {title:"来源",render:(_,source)=><div><a href={/^https?:\/\//i.test(source.homepage||source.url)?source.homepage||source.url:undefined} target="_blank" rel="noreferrer" className="font-medium">{source.name}</a><div className="mt-1 text-xs text-muted-foreground">{source.count} 条 · {source.last_success_at?new Date(source.last_success_at).toLocaleString():"尚未同步"}</div>{source.last_error?<div className="mt-1 text-xs text-destructive">{source.last_error}</div>:null}</div>},
            {title:"启用",render:(_,source)=><Switch aria-label={`启用 ${source.name}`} checked={source.enabled} disabled={!!busy} onCheckedChange={enabled=>void action(source.id,()=>adminRequest(`/prompt-sources/${source.id}`,{name:source.name,url:source.url,homepage:source.homepage,enabled,revision:Number(source.revision)},"PATCH"))}/>},
            {title:"状态",render:(_,source)=><Badge variant={source.last_error?"destructive":source.last_success_at?"secondary":"outline"}>{source.last_error?"失败":source.last_success_at?"已同步":"未同步"}</Badge>},
            {title:"操作",render:(_,source)=><div className="flex items-center gap-2"><Button size="sm" variant="outline" disabled={!!busy} onClick={()=>void sync(source.id)}>同步</Button><Button variant="ghost" size="icon" disabled={!!busy} onClick={()=>edit(source)} aria-label="编辑来源"><Pencil/></Button><Button variant="ghost" size="icon" disabled={!!busy} onClick={()=>setRemoving(source)} aria-label="删除来源"><Trash2/></Button></div>},
        ]}/>
        <AdminDrawer title={editing?"编辑来源":"新增来源"} open={editing!==undefined} onClose={()=>setEditing(undefined)}>
            {editing!==undefined&&<form key={editing?.id??"new"} className="space-y-4" onSubmit={event=>{event.preventDefault();void save(event.currentTarget);}}>
                <fieldset disabled={!!busy} className="space-y-4">
                    <Field label="名称"><Input name="name" required defaultValue={editing?.name}/></Field>
                    <Field label="JSON 地址"><Input name="url" required type="url" defaultValue={editing?.url}/></Field>
                    <Field label="来源主页"><Input name="homepage" type="url" defaultValue={editing?.homepage}/></Field>
                    <label className="flex items-center gap-2"><Switch name="enabled" defaultChecked={editing?.enabled??true}/>启用</label>
                    <p className="text-xs text-muted-foreground">JSON 顶层为数组，每项须有稳定的 id、title 和 prompt。同步失败时保留上次成功内容。</p>
                    <Button>保存</Button>
                </fieldset>
            </form>}
        </AdminDrawer>
        <AdminConfirm title={`删除来源「${removing?.name??""}」？`} description="该来源的提示词将不再公开展示，用户已收藏的副本保留。" open={!!removing} busy={!!busy} onClose={()=>setRemoving(null)} onConfirm={async()=>{
            if(removing&&await action(removing.id,()=>adminRequest(`/prompt-sources/${encodeURIComponent(removing.id)}`,undefined,"DELETE")))setRemoving(null);
        }}/>
    </section>;
}

export function SourcesPage(){return <SourceManager/>;}
