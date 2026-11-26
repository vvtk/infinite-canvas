import {useState} from "react";
import {queryPath,type AiLog} from "../../services/cloud/admin";
import type {ApiParams} from "../../services/cloud/query";
import {Button,Field,Input,Json,Status,fieldClass,useCloudQuery} from "./ui";
const states:Record<string,string>={running:"进行中",success:"成功",error:"失败",cancelled:"已取消"};
export function LogsPage({details=false}:{details?:boolean}){
    const [filters,setFilters]=useState<ApiParams>({}),[detail,setDetail]=useState<AiLog|null>(null);
    const query=useCloudQuery<{items:AiLog[]}>(queryPath(`/admin/${details?"ai-logs":"compute-logs"}`,filters));
    return <section className="space-y-4"><h1>{details?"AI 日志":"算力日志"}</h1><p className="text-sm text-muted-foreground">本站模型调用记录，用量以接口实际返回为准。费用缺失时显示空值。</p>
        <form className="flex flex-wrap items-end gap-3" onSubmit={e=>{e.preventDefault();const values=new FormData(e.currentTarget),next:ApiParams={};for(const [key,value] of values){if(!value)continue;next[key]=key==="from"||key==="to"?new Date(String(value)).toISOString():String(value);}setFilters(next);}}>
            <Field label="用户或模型"><Input name="keyword"/></Field><Field label="模型精确匹配"><Input name="model"/></Field><Field label="状态"><select className={fieldClass} name="status"><option value="">全部</option>{Object.entries(states).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></Field>
            <Field label="开始时间"><Input name="from" type="datetime-local"/></Field><Field label="结束时间"><Input name="to" type="datetime-local"/></Field><Button>查询</Button><Button type="reset" variant="outline" onClick={()=>setFilters({})}>重置</Button><Button type="button" variant="outline" onClick={query.refresh}>刷新</Button>
        </form><Status {...query}/>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{["时间","用户","模型 / 操作","状态","输入 / 输出 Token","耗时","操作"].map(x=><th className="p-2" key={x}>{x}</th>)}</tr></thead><tbody>{query.data?.items.map(row=><tr className="border-t border-border" key={row.userId+row.id}><td className="p-2">{new Date(row.startedAt).toLocaleString()}</td><td>{row.user.displayName||row.user.username}</td><td>{row.model} / {row.operation}</td><td>{states[row.status]||row.status}</td><td>{row.usage.inputTokens??"—"} / {row.usage.outputTokens??"—"}</td><td>{row.finishedAt?`${Math.max(0,(Date.parse(row.finishedAt)-Date.parse(row.startedAt))/1000).toFixed(1)} s`:"—"}</td><td>{details?<Button variant="outline" onClick={()=>setDetail(row)}>详情</Button>:"—"}</td></tr>)}</tbody></table></div>
        {detail?<section className="space-y-3"><Button variant="outline" onClick={()=>setDetail(null)}>关闭详情</Button><h2>请求 {detail.id}</h2><Json value={detail}/></section>:null}
    </section>;
}
