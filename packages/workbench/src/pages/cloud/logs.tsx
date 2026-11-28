import {useState} from "react";
import {Badge} from "@infinite-canvas/plugin-sdk/ui/badge";
import {AdminDrawer,AdminTable} from "./admin-controls";
import {Button,Input,Status,fieldClass,useCloudQuery} from "./ui";
import {Eye,RefreshCw} from "lucide-react";
import {queryPath,type AiLog} from "../../services/cloud/admin";
import type {ApiParams} from "../../services/cloud/query";
const statusNames:Record<string,string>={running:"进行中",success:"成功",error:"失败",cancelled:"已取消"};
const operationNames: Record<string, string> = { image: "生图", edit: "参考图生图", text: "文本", video: "视频生成", "video-query": "视频结果", audio: "音频" };
export function LogsPage({details=false}:{details?:boolean}){
    const [filters,setFilters]=useState<ApiParams>({});
    const [selected,setSelected]=useState<AiLog|null>(null);
    const path=details?"ai-logs":"compute-logs";
    const query=useCloudQuery<{items:AiLog[]}>(queryPath(`/admin/${path}`,filters));
    return <div className="space-y-5"><section className="rounded-2xl bg-card p-5"><form className="flex flex-wrap gap-2" onReset={()=>setFilters({})} onSubmit={event=>{
        event.preventDefault();
        const values=new FormData(event.currentTarget),from=String(values.get("from")??""),to=String(values.get("to")??"");
        setFilters({keyword:String(values.get("keyword")??""),model:String(values.get("model")??""),status:String(values.get("status")??""),from:from?new Date(from).toISOString():undefined,to:to?new Date(to).toISOString():undefined});
    }}>
        <Input className="w-auto max-w-full" name="keyword" aria-label="搜索用户或模型" placeholder="搜索用户或模型"/>
        <Input className="w-auto max-w-full" name="model" aria-label="模型名称（精确匹配）" placeholder="模型名称（精确匹配）"/>
        <select name="status" aria-label="状态" className={`${fieldClass} !w-auto`}><option value="">全部状态</option>{Object.entries(statusNames).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select>
        <Input className="w-auto max-w-full" name="from" type="datetime-local" aria-label="开始时间"/>
        <Input className="w-auto max-w-full" name="to" type="datetime-local" aria-label="结束时间"/>
        <Button>查询</Button><Button type="reset" variant="outline">重置</Button>
    </form></section>
    <section className="rounded-2xl bg-card p-5"><div className="mb-4 flex items-center justify-between"><div><h1 className="font-semibold">{details?"AI 日志":"算力日志"}</h1><p className="mt-1 text-xs text-muted-foreground">浏览器上报的本站模型调用记录，用量以接口实际返回为准，非结算账单。</p></div><Button variant="ghost" size="icon" onClick={query.refresh} aria-label="刷新日志"><RefreshCw/></Button></div><Status {...query}/>
    <AdminTable rowKey={row=>`${row.userId}:${row.id}`} items={query.data?.items??[]} minWidth="min-w-[1050px]" unit="条" columns={[
        {title:"时间",render:(_,row)=>new Date(row.startedAt).toLocaleString()},
        {title:"用户",render:(_,row)=>row.user.displayName||row.user.username},
        {title:"模型",render:(_,row)=>row.model},{title:"类型",render:(_,row)=>operationNames[row.operation]??row.operation},
        {title:"状态",render:(_,row)=><Badge variant={row.status==="error"?"destructive":"secondary"}>{statusNames[row.status]||row.status}</Badge>},
        {title:"耗时",render:(_,row)=>row.finishedAt?`${Math.max(0,(Date.parse(row.finishedAt)-Date.parse(row.startedAt))/1000).toFixed(1)} s`:"—"},
        {title:"输入 / 输出 Token",render:(_,row)=>`${row.usage.inputTokens??"—"} / ${row.usage.outputTokens??"—"}`},
        {title:"总 Token",render:(_,row)=>row.usage.totalTokens??"—"},
        ...(details?[{title:"操作",key:"view",render:(_:unknown,row:AiLog)=><Button variant="ghost" onClick={()=>setSelected(row)}><Eye/>详情</Button>}]:[]),
    ]}/></section>
    <AdminDrawer title="AI 调用详情" wide open={!!selected} onClose={()=>setSelected(null)}>{selected?<div className="space-y-5"><dl className="space-y-2">{[{key:"id",label:"请求 ID",children:selected.id},{key:"model",label:"模型",children:selected.model},{key:"media",label:"参考 / 输出媒体",children:`${selected.media.inputCount}（${selected.media.inputTypes.join("、")||"无"}）/ ${selected.media.outputCount}（${selected.media.outputType}）`},{key:"params",label:"参数",children:JSON.stringify(selected.parameters)}].map(({key,label,children})=><div key={key}><dt className="font-medium">{label}</dt><dd className="break-words text-muted-foreground">{children}</dd></div>)}</dl>{[["输入",selected.inputText],["输出",selected.outputText],["错误",selected.error]].map(([label,value])=><section key={label}><h2 className="mb-2 text-sm font-medium">{label}</h2><pre className="whitespace-pre-wrap break-words rounded-xl bg-muted p-4 text-sm">{value||"—"}</pre></section>)}</div>:null}</AdminDrawer></div>;
}
