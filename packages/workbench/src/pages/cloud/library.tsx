import {useEffect,useState} from "react";
import {Streamdown} from "streamdown";
import {adminRequest,fetchLibraryItem,queryPath,type LibraryItem,type LibraryData,type LibraryList,type ResourceKind,type PublicSettings} from "../../services/cloud/admin";
import {assertCloudSession,getCloudWeb} from "../../services/cloud/runtime";
import {workflowGraphError} from "../../services/cloud/tutorial-workflow-types";
import {LibraryEditor} from "./library-editor";
import {WorkflowDocumentPreview} from "./workflow-document-preview";
import {saveTutorial} from "../../services/cloud/tutorial-workflow-editor";
import {Button,Field,Input,Status,fieldClass,useAction,useCloudQuery} from "./ui";
export const libraryNames:Record<ResourceKind,string>={prompts:"提示词",tutorials:"教程",skills:"技能",assets:"素材"};
function safeHref(value?:string){if(!value)return undefined;try{const url=new URL(value,location.origin);return ["http:","https:"].includes(url.protocol)?url.href:undefined;}catch{return undefined;}}
export function LibraryDetail({item}:{item:LibraryItem}){
    const data=item.data;
    return <article className="space-y-3 rounded-xl border border-border p-4"><h2 className="font-semibold">{data.title}</h2>{safeHref(data.coverUrl)?<img alt={data.title} src={safeHref(data.coverUrl)} className="max-h-96 max-w-full rounded-lg"/>:null}<p>{data.description}</p>
        {item.kind==="tutorials"?(data.format==="markdown"?<Streamdown>{data.content||""}</Streamdown>:null):<pre className="whitespace-pre-wrap break-words">{data.prompt||data.instructions||data.content||""}</pre>}
        {data.format==="link"?(safeHref(data.href)?<a className="text-primary underline" href={safeHref(data.href)} target="_blank" rel="noreferrer">打开教程链接</a>:<p role="alert" className="text-destructive">教程链接无效，请联系管理员修正。</p>):null}
        {data.assetKind==="image"&&data.mediaId?<img alt={data.title} src={`/api/library/media/${encodeURIComponent(data.mediaId)}`} className="max-h-96 max-w-full"/>:null}
        {data.assetKind==="video"&&data.mediaId?<video controls src={`/api/library/media/${encodeURIComponent(data.mediaId)}`} className="max-h-96 max-w-full"/>:null}
        {data.referenceImageUrls?.length?<div className="flex flex-wrap gap-2">{data.referenceImageUrls.filter(url=>safeHref(url)).map(url=><img key={url} alt="参考图" src={safeHref(url)} className="max-h-48 max-w-full"/>)}</div>:null}
        {data.author?<p>作者：{data.author}</p>:null}{safeHref(data.sourceUrl)?<a className="text-primary underline" href={safeHref(data.sourceUrl)} target="_blank" rel="noreferrer">查看来源</a>:null}
        {data.format==="workflow"?(data.workflow?<WorkflowDocumentPreview workflow={data.workflow}/>:<p role="alert" className="text-destructive">流程详情缺少流程文档。</p>):null}
    </article>;
}
export function LibraryPage({kind,admin=false}:{kind:ResourceKind;admin?:boolean}){
    const [keyword,setKeyword]=useState(""),[category,setCategory]=useState(""),[tag,setTag]=useState(""),[search,setSearch]=useState(""),[page,setPage]=useState(1),[pageSize,setPageSize]=useState(20),[sourceId,setSourceId]=useState("");
    const [editor,setEditor]=useState<{item:LibraryItem|null;format?:LibraryData["format"]}|null>(null),[detail,setDetail]=useState<LibraryItem|null>(null),[selected,setSelected]=useState<string[]>([]);
    const query=useCloudQuery<LibraryList>(queryPath(admin?`/admin/${kind}`:`/library/${kind}`,{keyword:search,category,tag,sourceId,page,pageSize}),admin);
    const sources=useCloudQuery<{items:{id:string;name:string;homepage:string}[]}>("/library/prompt-sources",false);
    const settings=useCloudQuery<PublicSettings>("/library/settings",false);
    const {busy,run}=useAction(query.refresh),bridge=getCloudWeb();
    useEffect(()=>setSelected([]),[kind,page,pageSize,search,category,tag,sourceId]);
    const items=query.data?.items||[];
    const remove=(ids:string[])=>{if(confirm(`删除 ${ids.length} 条${libraryNames[kind]}？已收藏的独立副本保留。`))void run(async()=>{await adminRequest(`/${kind}/delete`,{ids});setSelected([]);});};
    const open=async(item:LibraryItem,intent?:"copy")=>{
        const expected=assertCloudSession(undefined,admin);
        const full=admin?(kind==="tutorials"?await adminRequest<LibraryItem>(`/tutorials/${encodeURIComponent(item.id)}`):item):await fetchLibraryItem(kind,item.id);
        assertCloudSession(expected,admin);
        if(!intent){setDetail(full);return;}
        if(full.data.format==="workflow"){
            if(!bridge?.openWorkflow)throw new Error("尚未接入画布流程桥接");
            if(!full.data.workflow)throw new Error("流程详情缺少流程文档");
            const error=workflowGraphError(full.data.workflow);if(error)throw new Error(error);
            await bridge.openWorkflow(full,"copy");
        }else if(kind!=="tutorials"){
            const consume=kind==="skills"?bridge?.saveSkill:kind==="assets"?bridge?.saveAsset:bridge?.usePrompt;
            if(!consume)throw new Error(kind==="skills"?"尚未接入 Skill 下载":"尚未接入私人数据保存桥接");
            await consume(full);
        }
    };
    if(!admin&&settings.data?.publicContent[kind]===false)return <p>本站暂未开放{libraryNames[kind]}。</p>;
    return <section className="space-y-4"><h1 className="text-lg font-semibold">{admin?"管理":"公共"}{libraryNames[kind]}</h1>
        <form className="flex flex-wrap items-end gap-3" onSubmit={e=>{e.preventDefault();setSearch(keyword);setPage(1);}}><Field label="关键词"><Input value={keyword} onChange={e=>setKeyword(e.target.value)}/></Field><Field label="分类"><select className={fieldClass} value={category} onChange={e=>{setCategory(e.target.value);setPage(1);}}><option value="">全部</option>{query.data?.categories.map(value=><option key={value}>{value}</option>)}</select></Field><Field label="标签"><select className={fieldClass} value={tag} onChange={e=>{setTag(e.target.value);setPage(1);}}><option value="">全部</option>{query.data?.tags.map(value=><option key={value}>{value}</option>)}</select></Field><Field label="来源"><select className={fieldClass} disabled={kind!=="prompts"} value={sourceId} onChange={e=>{setSourceId(e.target.value);setPage(1);}}><option value="">全部</option>{sources.data?.items.map(source=><option key={source.id} value={source.id}>{source.name}</option>)}</select></Field><Button>查询</Button><Button type="button" variant="outline" onClick={query.refresh}>刷新</Button></form>
        <Status {...query}/>{kind==="prompts"&&sources.error?<p role="alert" className="text-destructive">{sources.error}</p>:null}{!admin?<Status loading={settings.loading} error={settings.error}/>:null}
        {admin?<div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={()=>setEditor({item:null})}>新增</Button><Button disabled={busy||!selected.length} variant="destructive" onClick={()=>remove(selected)}>批量删除</Button>{kind==="tutorials"?<Button disabled={busy} onClick={()=>setEditor({item:null,format:"workflow"})}>新增节点流程</Button>:null}</div>:null}
        {editor?<LibraryEditor key={editor.item?.id||editor.format||"new"} kind={kind} item={editor.item} initialFormat={editor.format} onClose={()=>setEditor(null)} onSaved={query.refresh}/>:null}
        {detail?<div><Button variant="outline" onClick={()=>setDetail(null)}>关闭详情</Button><LibraryDetail item={detail}/></div>:null}
        {!query.loading&&!query.error&&items.length===0?<p>暂无内容</p>:null}
        <div className="grid gap-3 md:grid-cols-2">{items.map(item=><article key={item.id} className="space-y-3 rounded-xl border border-border bg-card p-4">
            {admin?<label><input type="checkbox" checked={selected.includes(item.id)} onChange={e=>setSelected(ids=>e.target.checked?[...ids,item.id]:ids.filter(id=>id!==item.id))}/> 选择 · {item.published?"已发布":"草稿 / 下架"} · 排序 {item.position}</label>:null}
            {safeHref(item.data.coverUrl)?<img src={safeHref(item.data.coverUrl)} alt="" loading="lazy" className="h-36 w-full rounded-lg object-cover"/>:null}
            <h2 className="font-medium">{item.data.title}</h2><p className="text-sm text-muted-foreground">{item.data.description}</p><p className="text-xs">{item.data.category} · {item.data.tags.join("、")}</p>{item.sourceId&&!item.remotePresent?<p>远程条目已移除</p>:null}
            <div className="flex flex-wrap gap-2"><Button disabled={busy} variant="outline" onClick={()=>void run(()=>open(item),false)}>{item.data.format==="workflow"?"预览流程":"查看详情"}</Button>
            {admin?<><Button disabled={busy} onClick={()=>void run(async()=>{
                const full=kind==="tutorials"?await adminRequest<LibraryItem>(`/tutorials/${encodeURIComponent(item.id)}`):item;
                setEditor({item:full});
            },false)}>编辑</Button><Button disabled={busy} variant="outline" onClick={()=>void run(async()=>{const full=kind==="tutorials"?await adminRequest<LibraryItem>(`/tutorials/${encodeURIComponent(item.id)}`):item;if(kind==="tutorials")await saveTutorial(full.data,!full.published,full.position,full);else await adminRequest(`/${kind}/${encodeURIComponent(item.id)}`,{data:full.data,published:!full.published,position:full.position,revision:full.revision},"PATCH");})}>{item.published?"下架":"发布"}</Button><Button disabled={busy} variant="destructive" onClick={()=>remove([item.id])}>删除</Button></>:<>
                {kind==="prompts"?<Button variant="outline" disabled={busy} onClick={()=>void run(()=>navigator.clipboard.writeText(item.data.prompt||""))}>复制提示词</Button>:null}
                {kind!=="tutorials"||item.data.format==="workflow"?<Button disabled={busy||(kind!=="skills"&&!query.session?.userId)||!(item.data.format==="workflow"?bridge?.openWorkflow:kind==="skills"?bridge?.saveSkill:kind==="assets"?bridge?.saveAsset:bridge?.usePrompt)} onClick={()=>void run(()=>open(item,"copy"),false)}>{item.data.format==="workflow"?"复制到画布":kind==="skills"?"下载 Skill":kind==="prompts"?"使用提示词":"保存私人副本"}</Button>:null}
                {kind==="skills"?<p className="basis-full text-xs text-muted-foreground">下载 SKILL.md 后，需在 Agent 中手动导入。</p>:null}
            </>}</div>
        </article>)}</div>
        <div className="flex flex-wrap items-center gap-3"><Button variant="outline" disabled={page<=1||query.loading} onClick={()=>setPage(value=>value-1)}>上一页</Button><span>第 {page} 页 · 共 {query.data?.total??"—"} 条</span><Button variant="outline" disabled={query.loading||!query.data||page*pageSize>=query.data.total} onClick={()=>setPage(value=>value+1)}>下一页</Button><Field label="每页条数"><select className={fieldClass} value={pageSize} onChange={e=>{setPageSize(Number(e.target.value));setPage(1);}}>{[10,20,50].map(size=><option key={size}>{size}</option>)}</select></Field></div>
    </section>;
}
