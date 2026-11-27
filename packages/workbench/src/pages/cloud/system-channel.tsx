import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {toast as message} from "sonner";
import {Button,Status} from "./ui";
import {ListPagination} from "../../components/ui/list-pagination";
import {ChannelSegments} from "../../components/layout/channel-segments";
import {cloudSessionKey,getCloudWeb,useCloudSession} from "../../services/cloud/runtime";
import {accountChannelPrefix} from "../../features/llmroam/credentials";
import {modelCapabilityLabels} from "../../constant/labels";
import { ListPlus, Trash2 } from "lucide-react";
import { adminRequest } from "../../services/cloud/admin";
import {useConfigStore} from "../../stores/use-config-store";
import {guessCapability} from "../../lib/model-utils";
import { AdminModelSelect } from "./system-model-select";
import { AdminModelScriptEditor } from "./system-model-script-editor";
import { SystemPreferencesForm } from "./system-preferences-form";
import { pruneSystemModels, type SystemChannelConfig, type SystemChannelSnapshot, type SystemModel } from "../../../../../shared/system-channel";

export function SystemChannelPage({ modelsOnly = false }: { modelsOnly?: boolean }) {
    const [draft, setDraft] = useState<SystemChannelConfig | null>(null);
    const [saving, setSaving] = useState(false);
    const [selectOpen, setSelectOpen] = useState(false);
    const [scriptTarget, setScriptTarget] = useState<SystemModel | null>(null);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const session=useCloudSession();
    const channel=useConfigStore(state=>state.config.channels.find(item=>item.id===`${accountChannelPrefix}${session?.userId}`));
    const query = useQuery({ queryKey: ["admin", "system-channel",cloudSessionKey()], queryFn: ({signal}) => adminRequest<SystemChannelSnapshot>("/system-channel",undefined,"GET",signal), refetchOnWindowFocus: false,refetchOnReconnect:false });
    useEffect(() => { if (query.data) { setDraft(query.data.data); setPage(1); } }, [query.data]);
    const updateModels = (models: SystemModel[]) => {
        setDraft(current => current && pruneSystemModels({ ...current, models }));
        setPage(current => Math.min(current, Math.max(1, Math.ceil(models.length / pageSize))));
    };
    const save = async () => {
        if (!draft || !query.data || saving) return;
        setSaving(true);
        try {
            await adminRequest("/system-channel", { data: draft, revision: query.data.revision }, "PATCH");
            await query.refetch();
            void getCloudWeb()?.systemChannelChanged?.()?.catch(()=>message.warning("配置已保存，当前账号的模型配置刷新失败"));
            message.success("系统渠道已保存");
        } catch (error) { message.error(error instanceof Error ? error.message : "保存失败"); }
        finally { setSaving(false); }
    };
    if (query.isPending) return <Status loading/>;
    if (!draft) return <div><Status loading={false} error={query.error?.message??"配置加载失败"}/><Button onClick={()=>void query.refetch()}>重试</Button></div>;
    return <section className="space-y-6 rounded-2xl bg-card p-5 md:p-7">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-lg font-semibold">{modelsOnly ? "系统渠道模型" : "系统渠道配置"}</h1><p className="mt-1 text-sm text-muted-foreground">{modelsOnly ? "选择登录渠道模型，为每个模型指定能力和调用脚本。" : "管理开放模型与默认参数，用户的本地个性化配置优先。"}</p></div><div className="flex gap-2"><Button variant="outline" disabled={saving||query.isFetching} onClick={()=>void query.refetch()}>重新加载</Button><Button disabled={saving||query.isFetching} onClick={()=>void save()}>保存配置</Button></div></div>
        {query.error&&<Status loading={false} error={query.error.message}/>}
        <fieldset disabled={saving} className="space-y-6">
        {modelsOnly ? <>
            <div className="flex items-center justify-between"><span className="text-sm text-muted-foreground">已选 {draft.models.length} 个模型</span><Button variant="outline" onClick={()=>setSelectOpen(true)}><ListPlus/>选择模型</Button></div>
            <div className="divide-y divide-border rounded-xl border border-border px-3">{draft.models.length ? draft.models.slice((page - 1) * pageSize, page * pageSize).map(model => <div key={model.name} className="flex flex-wrap items-center gap-3 py-3"><span className="min-w-0 flex-1 break-all text-sm font-medium">{model.name}</span><ChannelSegments label={`${model.name} 的模型能力`} value={model.capability} options={["image","video","text","audio"] as const} labels={modelCapabilityLabels} onChange={capability => updateModels(draft.models.map(item => item.name === model.name ? { ...item, capability: capability as SystemModel["capability"] } : item))} /><Button size="sm" variant="outline" onClick={()=>setScriptTarget(model)}>{model.script ? "已配置脚本" : "调用脚本"}</Button><Button size="icon-sm" variant="ghost" aria-label={`移除 ${model.name}`} onClick={()=>updateModels(draft.models.filter(item=>item.name!==model.name))}><Trash2/></Button></div>) : <p className="py-10 text-center text-sm text-muted-foreground">暂无模型，请从登录渠道读取或手动添加。</p>}</div>
            {draft.models.length ? <ListPagination current={page} pageSize={pageSize} total={draft.models.length} onChange={(next, size) => { setPage(next); setPageSize(size); }} /> : null}
            <p className="text-xs text-muted-foreground">移除模型或调整能力会清除不再有效的开放项和默认模型；保存后生效。</p>
            {selectOpen&&<AdminModelSelect channel={channel || null} selectedNames={draft.models.map(model => model.name)} onConfirm={names => updateModels(names.map(name => draft.models.find(model => model.name === name) || { name, capability: guessCapability(name) }))} onClose={()=>setSelectOpen(false)}/>}
            {scriptTarget&&<AdminModelScriptEditor capability={scriptTarget.capability} modelName={scriptTarget.name} value={scriptTarget.script??""} onSave={script => updateModels(draft.models.map(model => model.name === scriptTarget?.name ? { ...model, script: script || undefined } : model))} onClose={()=>setScriptTarget(null)}/>}
        </> : <>
            <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">系统可用模型</legend>
                {draft.models.length?<div className="flex flex-wrap gap-3">{draft.models.map(model=><label key={model.name} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.enabledModels.includes(model.name)} onChange={event=>{
                    const checked=event.target.checked;
                    setDraft(current=>current&&pruneSystemModels({...current,enabledModels:checked?[...current.enabledModels,model.name]:current.enabledModels.filter(name=>name!==model.name)}));
                }}/>{model.name}</label>)}</div>:<p className="text-sm text-muted-foreground">请先在系统渠道模型中配置模型。</p>}
            </fieldset>
            <SystemPreferencesForm value={draft.defaults} models={draft.models.filter(model => draft.enabledModels.includes(model.name))} onChange={(key, value) => setDraft({ ...draft, defaults: { ...draft.defaults, [key]: value } })} />
        </>}
        </fieldset>
    </section>;
}
