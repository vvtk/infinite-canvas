import {useState} from "react";
import {useNavigate} from "react-router-dom";
import {toast as message} from "sonner";
import {Badge} from "@infinite-canvas/plugin-sdk/ui/badge";
import {AdminConfirm,AdminDrawer,AdminTable} from "./admin-controls";
import {Button,Field,Input,Status,fieldClass,useAction} from "./ui";
import {cloudSessionKey} from "../../services/cloud/runtime";
import {saveTutorial} from "../../services/cloud/tutorial-workflow-editor";
import {WorkflowDocumentPreview} from "./workflow-document-preview";
import {safeHref} from "./library";
import {useQuery,useQueryClient} from "@tanstack/react-query";
import {Eye,Pencil,Plus,RefreshCw,Trash2,Workflow} from "lucide-react";
import {Streamdown} from "streamdown";
import {adminRequest,queryPath,type LibraryItem,type LibraryList,type ResourceKind} from "../../services/cloud/admin";
import {ContentEditor} from "./library-editor";
import {SourceManager} from "./sources";
const names:Record<ResourceKind,string>={prompts:"提示词",tutorials:"教程",skills:"Skill",assets:"素材"};
export default function AdminLibraryPage({kind}:{kind:ResourceKind}){
    const client=useQueryClient();
    const navigate=useNavigate();
    const queryKey=["admin","library",kind,cloudSessionKey()];
    const [keyword,setKeyword]=useState("");const [category,setCategory]=useState<string>();const [tag,setTag]=useState<string>();
    const [filters,setFilters]=useState({keyword:"",category:"",tag:""});const [page,setPage]=useState(1);const [pageSize,setPageSize]=useState(10);
    const [editor,setEditor]=useState<{item:LibraryItem|null}|null>(null);const [view,setView]=useState<LibraryItem|null>(null);const [sources,setSources]=useState(false);const [selected,setSelected]=useState<string[]>([]);
    const [removing,setRemoving]=useState<string[]>([]);
    const query=useQuery({queryKey:[...queryKey,filters,page,pageSize],queryFn:({signal})=>adminRequest<LibraryList>(queryPath(`/${kind}`,{...filters,page,pageSize}),undefined,"GET",signal)});
    const refresh=async()=>{await Promise.all([client.invalidateQueries({queryKey}),client.invalidateQueries({queryKey:["library"]}),client.invalidateQueries({queryKey:["prompts"]}),client.invalidateQueries({queryKey:["side-panel-prompts"]})]);};
    const {busy,run}=useAction(()=>void refresh());
    const remove=(ids:string[])=>setRemoving(ids);
    const fullItem=(item:LibraryItem)=>kind==="tutorials"?adminRequest<LibraryItem>(`/tutorials/${encodeURIComponent(item.id)}`):Promise.resolve(item);
    const open=async(item:LibraryItem,intent:"view"|"edit")=>{
        if(kind==="tutorials"&&intent==="edit"&&item.data.format==="workflow"){void navigate(`/canvas/workflow/${encodeURIComponent(item.id)}`);return;}
        try{const full=await fullItem(item);if(intent==="edit")setEditor({item:full});else setView(full);}
        catch(error){message.error(error instanceof Error?error.message:"加载失败");}
    };
    const publish=(item:LibraryItem)=>run(async()=>{
        const full=await fullItem(item);
        if(kind==="tutorials")await saveTutorial(full.data,!item.published,full.position,full);
        else await adminRequest(`/${kind}/${encodeURIComponent(full.id)}`,{data:full.data,published:!item.published,position:full.position,revision:full.revision},"PATCH");
    });
    const syncAll=()=>run(async()=>{
        const result=await adminRequest<{results:Array<{status:string}>}>("/prompt-sources/sync",{});
        if(result.results.some(item=>item.status==="error"))message.warning("部分同步失败，请在来源中查看原因");
    });
    const apply=()=>{setFilters({keyword,category:category??"",tag:tag??""});setPage(1);setSelected([]);};
    const reset=()=>{setKeyword("");setCategory(undefined);setTag(undefined);setFilters({keyword:"",category:"",tag:""});setPage(1);setSelected([]);};
    return <div className="space-y-5">
        <section className="rounded-2xl bg-card p-5"><form className="flex flex-wrap items-end gap-4" onSubmit={event=>{event.preventDefault();apply();}}>
            <div className="min-w-48 flex-1"><Field label="关键词"><Input placeholder={`搜索标题或${names[kind]}内容`} value={keyword} onChange={event=>setKeyword(event.target.value)}/></Field></div>
            <Field label="分类"><select className={fieldClass} value={category??""} onChange={event=>setCategory(event.target.value)}><option value="">全部分类</option>{query.data?.categories.map(value=><option key={value}>{value}</option>)}</select></Field>
            <Field label="标签"><select className={fieldClass} value={tag??""} onChange={event=>setTag(event.target.value)}><option value="">全部标签</option>{query.data?.tags.map(value=><option key={value}>{value}</option>)}</select></Field>
            <Button type="button" variant="outline" onClick={reset}>重置</Button><Button>查询</Button>
        </form></section>
    <section className="rounded-2xl bg-card p-5"><div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-semibold">{names[kind]}列表 <span className="ml-2 text-xs font-normal text-muted-foreground">{query.data?.total??0} 条</span></h1>
        <div className="flex flex-wrap gap-2">
            <Button variant="destructive" disabled={busy||!selected.length} onClick={()=>remove(selected)}><Trash2/>批量删除</Button>
            {kind==="prompts"&&<><Button variant="outline" onClick={()=>setSources(true)}>来源与同步</Button><Button variant="outline" disabled={busy} onClick={()=>void syncAll()}>全部同步</Button></>}
            <Button onClick={()=>setEditor({item:null})}><Plus/>新增</Button>
            {kind==="tutorials"&&<Button variant="outline" onClick={()=>void navigate("/canvas/workflow/new")}><Workflow/>新增节点流程</Button>}
            <Button variant="ghost" size="icon" onClick={()=>void refresh()} aria-label="刷新列表"><RefreshCw/></Button>
        </div>
    </div><Status loading={query.isFetching} error={query.error?.message}/>
    <AdminTable items={query.data?.items??[]} rowKey={item=>item.id} minWidth="min-w-[850px]" pagination={{current:page,pageSize,total:query.data?.total??0,onChange:(next,size)=>{setPage(next);setPageSize(size);setSelected([]);}}} columns={[
        {title:"选择",render:(_,item)=><input type="checkbox" aria-label={`选择 ${item.data.title}`} checked={selected.includes(item.id)} onChange={event=>setSelected(ids=>event.target.checked?[...ids,item.id]:ids.filter(id=>id!==item.id))}/>},
        {title:"封面",render:(_,item)=>safeHref(item.data.coverUrl)?<img alt="" src={safeHref(item.data.coverUrl)} width={56} height={42} className="h-[42px] w-14 rounded-md object-cover"/>:<span className="text-muted-foreground">—</span>},
        {title:"标题",render:(_,item)=><div><div className="flex items-center gap-2 font-medium">{item.data.format==="workflow"?<Workflow className="size-4 shrink-0"/>:null}{item.data.title}</div>{item.sourceId&&!item.remotePresent?<span className="text-xs text-muted-foreground">远程条目已移除</span>:null}</div>},
        {title:"分类",render:(_,item)=>item.data.category||"—"},{title:"标签",render:(_,item)=><div className="flex flex-wrap gap-1">{item.data.tags.map(value=><Badge key={value} variant="outline">{value}</Badge>)}</div>},
        {title:"状态",render:(_,item)=><Badge variant={item.published?"secondary":"outline"}>{!item.remotePresent?"远端已下架":item.published?"已发布":"草稿 / 下架"}</Badge>},
        {title:"操作",render:(_,item)=><div className="flex items-center gap-1">
            <Button variant="ghost" size="icon" aria-label="预览" onClick={()=>void open(item,"view")}><Eye/></Button>
            <Button variant="ghost" size="icon" aria-label="编辑" onClick={()=>void open(item,"edit")}><Pencil/></Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={()=>void publish(item)}>{item.published?"下架":"发布"}</Button>
            <Button variant="ghost" size="icon" aria-label="删除" disabled={busy} onClick={()=>remove([item.id])}><Trash2/></Button>
        </div>},
    ]}/></section>
    {editor&&<ContentEditor key={editor.item?.id??"new"} kind={kind} item={editor.item} onClose={()=>setEditor(null)} onSaved={()=>void refresh()}/>}
    {sources&&<AdminDrawer title="来源与同步" open wide onClose={()=>setSources(false)}><SourceManager/></AdminDrawer>}
    <AdminConfirm title={`删除选中的 ${removing.length} 条${names[kind]}？`} description={kind==="prompts"?"人工删除的远程条目不会在后续同步中重新出现。":"已收藏的独立副本保留。"} open={!!removing.length} busy={busy} onClose={()=>setRemoving([])} onConfirm={async()=>{
        if(await run(()=>adminRequest(`/${kind}/delete`,{ids:removing}))){setSelected([]);setRemoving([]);}
    }}/>
    <AdminDrawer title={view?.data.title??"预览"} wide open={!!view} onClose={()=>setView(null)}>{view?<div className="space-y-5">{safeHref(view.data.coverUrl)?<img alt="" src={safeHref(view.data.coverUrl)} className="max-w-full rounded-lg"/>:null}<p className="text-sm text-muted-foreground">{view.data.description}</p>{view.data.format==="workflow"?(view.data.workflow?<WorkflowDocumentPreview workflow={view.data.workflow}/>:<p role="alert">流程详情缺少流程文档。</p>):kind==="tutorials"&&view.data.format==="markdown"?<Streamdown>{view.data.content||""}</Streamdown>:kind==="assets"&&view.data.assetKind!=="text"?(view.data.assetKind==="video"?<video controls src={`/api/library/media/${view.data.mediaId}`} className="w-full rounded-xl"/>:<img alt={view.data.title} src={`/api/library/media/${encodeURIComponent(view.data.mediaId??"")}`} className="max-w-full"/>):<pre className="whitespace-pre-wrap break-words text-sm">{view.data.prompt||view.data.instructions||view.data.content||view.data.href}</pre>}</div>:null}</AdminDrawer>
    </div>;
}
