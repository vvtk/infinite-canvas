import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {toast as message} from "sonner";
import {Button,Status} from "./ui";
import {ListPagination} from "../../components/ui/list-pagination";
import {ChannelSegments} from "../../components/layout/channel-segments";
import {cloudSessionKey,getCloudWeb,useCloudSession} from "../../services/cloud/runtime";
import {accountChannelPrefix} from "../../features/llmroam/credentials";
import {modelCapabilityLabels} from "../../constant/labels";
import { ChevronRight, CodeXml, ListPlus, Trash2 } from "lucide-react";
import { adminRequest } from "../../services/cloud/admin";
import {useConfigStore} from "../../stores/use-config-store";
import {guessCapability} from "../../lib/model-utils";
import { AdminModelSelect } from "./system-model-select";
import { ModelCallSelectModal, resolveSystemCallScript } from "../../components/layout/model-call-select-modal";
import { GenerationPreferences } from "@workbench/components/layout/config-preferences";
import { ModelPicker } from "@workbench/components/model-picker";
import { pruneSystemModels, type SystemChannelConfig, type SystemChannelSnapshot, type SystemModel } from "../../../../../shared/system-channel";

export function SystemChannelPage({ modelsOnly = false }: { modelsOnly?: boolean }) {
    const [draft, setDraft] = useState<SystemChannelConfig | null>(null);
    const [saving, setSaving] = useState(false);
    const [selectOpen, setSelectOpen] = useState(false);
    const [scriptTarget, setScriptTarget] = useState<{ name: string; trigger: HTMLButtonElement } | null>(null);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const session=useCloudSession();
    const channel=useConfigStore(state=>state.config.channels.find(item=>item.id===`${accountChannelPrefix}${session?.userId}`));
    const query = useQuery({ queryKey: ["admin", "system-channel",cloudSessionKey()], queryFn: ({signal}) => adminRequest<SystemChannelSnapshot>("/system-channel",undefined,"GET",signal), refetchOnWindowFocus: false,refetchOnReconnect:false });
    // 支持拆分模型的 API 即使未选模型也会返回空字符串，不能用自动补全后的草稿判断。
    const supportsLayerSplitModel = query.data?.data.defaults.layerSplitModel !== undefined;
    useEffect(() => { if (query.data) { setDraft(pruneSystemModels(query.data.data)); setPage(1); } }, [query.data]);
    const updateModels = (models: SystemModel[]) => {
        setDraft(current => current && pruneSystemModels({ ...current, models }));
        setPage(current => Math.min(current, Math.max(1, Math.ceil(models.length / pageSize))));
    };
    const save = async () => {
        if (!draft || !query.data || saving) return;
        setSaving(true);
        try {
            const data = supportsLayerSplitModel ? draft : { ...draft, defaults: { ...draft.defaults, layerSplitModel: undefined } };
            await adminRequest("/system-channel", { data, revision: query.data.revision }, "PATCH");
            await query.refetch();
            void getCloudWeb()?.systemChannelChanged?.()?.catch(()=>message.warning("配置已保存，当前账号的模型配置刷新失败"));
            message.success("系统渠道已保存");
        } catch (error) { message.error(error instanceof Error ? error.message : "保存失败"); }
        finally { setSaving(false); }
    };
    const targetModel = draft?.models.find((model) => model.name === scriptTarget?.name);
    const updateModel = (name: string, patch: Partial<SystemModel>) => setDraft(current => current && pruneSystemModels({
        ...current,
        models: current.models.map(model => model.name === name ? { ...model, ...patch } : model),
    }));
    if (query.isPending) return <Status loading/>;
    if (!draft) return <div><Status loading={false} error={query.error?.message??"配置加载失败"}/><Button onClick={()=>void query.refetch()}>重试</Button></div>;
    return <section className="space-y-6 rounded-2xl bg-card p-5 md:p-7">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-lg font-semibold">{modelsOnly ? "系统渠道模型" : "系统渠道配置"}</h1><p className="mt-1 text-sm text-muted-foreground">{modelsOnly ? "选择登录渠道模型，为每个模型指定能力和调用脚本。" : "管理开放模型与默认参数，用户的本地个性化配置优先。"}</p></div><div className="flex gap-2"><Button variant="outline" disabled={saving||query.isFetching} onClick={()=>void query.refetch()}>重新加载</Button><Button disabled={saving||query.isFetching} onClick={()=>void save()}>保存配置</Button></div></div>
        {query.error&&<Status loading={false} error={query.error.message}/>}
        <fieldset disabled={saving} className="space-y-6">
        {modelsOnly ? <>
            <div className="flex items-center justify-between"><span className="text-sm text-muted-foreground">已选 {draft.models.length} 个模型</span><Button variant="outline" onClick={()=>setSelectOpen(true)}><ListPlus/>选择模型</Button></div>
            <div className="divide-y divide-border rounded-xl border border-border px-3">
                {draft.models.length ? draft.models.slice((page - 1) * pageSize, page * pageSize).map(model => {
                    const script = resolveSystemCallScript(model, model.script ? { name: model.scriptName, source: model.script } : undefined);
                    return <div key={model.name} className="flex flex-wrap items-center gap-3 py-3">
                        <span className="min-w-0 flex-1 break-all text-sm font-medium">{model.name}</span>
                        <ChannelSegments label={`${model.name} 的模型能力`} value={model.capability} options={["image", "video", "text", "audio"] as const} labels={modelCapabilityLabels} onChange={capability => {
                            if (capability !== model.capability) updateModel(model.name, { capability, script: undefined, scriptName: undefined });
                        }} />
                        <Button type="button" size="sm" variant="outline" className="min-w-0 max-w-full justify-start" aria-haspopup="dialog" aria-label={`${model.name} 选择调用方式`} title={script?.name} onClick={event => setScriptTarget({ name: model.name, trigger: event.currentTarget })}>
                            {script?.logo ? <img alt="" src={script.logo} className={`size-4 object-contain ${script.invertInDark ? "dark:invert" : ""}`} /> : <CodeXml aria-hidden="true" />}
                            <span className="max-w-40 truncate">{script?.name ?? "选择调用方式"}</span><ChevronRight aria-hidden="true" />
                        </Button>
                        <Button size="icon-sm" variant="ghost" aria-label={`移除 ${model.name}`} onClick={() => updateModels(draft.models.filter(item => item.name !== model.name))}><Trash2 /></Button>
                    </div>;
                }) : <p className="py-10 text-center text-sm text-muted-foreground">暂无模型，请从登录渠道读取或手动添加。</p>}
            </div>
            {draft.models.length ? <ListPagination current={page} pageSize={pageSize} total={draft.models.length} onChange={(next, size) => { setPage(next); setPageSize(size); }} /> : null}
            <p className="text-xs text-muted-foreground">移除模型或调整能力会清除不再有效的开放项和默认模型；保存后生效。</p>
            {selectOpen&&<AdminModelSelect channel={channel || null} selectedNames={draft.models.map(model => model.name)} onConfirm={names => updateModels(names.map(name => draft.models.find(model => model.name === name) || { name, capability: guessCapability(name) }))} onClose={()=>setSelectOpen(false)}/>}
            {scriptTarget && targetModel && <ModelCallSelectModal mode="system" model={targetModel} trigger={scriptTarget.trigger}
                currentScript={targetModel.script ? { name: targetModel.scriptName, source: targetModel.script } : undefined}
                onSelect={(model, script) => updateModel(targetModel.name, { capability: model.capability, script: script.source, scriptName: script.name })}
                onReset={() => updateModel(targetModel.name, { script: undefined, scriptName: undefined })}
                onClose={() => setScriptTarget(null)} />}
        </> : <>
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div><h2 className="text-sm font-semibold">系统可用模型</h2><p className="mt-1 text-sm text-muted-foreground">已开放 {draft.enabledModels.length} / {draft.models.length} 个模型</p></div>
                <Button variant="outline" disabled={!draft.models.length} onClick={() => setSelectOpen(true)}><ListPlus/>管理可用模型</Button>
            </div>
            {!draft.models.length && <p className="text-sm text-muted-foreground">请先在系统渠道模型中配置模型。</p>}
            {selectOpen && <AdminModelSelect channel={null} catalog={draft.models.map(model => model.name)} selectedNames={draft.enabledModels} onConfirm={enabledModels => setDraft(current => current && pruneSystemModels({ ...current, enabledModels }))} onClose={() => setSelectOpen(false)} />}
            <section className="space-y-4 border-t border-border pt-6">
                <h2 className="text-base font-semibold">Codex 模型配置</h2>
                {draft.codexModels ? <>
                    <p className="text-sm text-muted-foreground">仅勾选支持 Responses 流式输出和工具调用的文本模型。</p>
                    <div className="flex flex-wrap gap-4">{draft.models.filter(m => m.capability === "text" && draft.enabledModels.includes(m.name)).map(({ name }) => {
                        const models = draft.codexModels!;
                        return <label key={name} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={models.includes(name)} onChange={event => setDraft(pruneSystemModels({ ...draft, codexModels: event.target.checked ? [...models, name] : models.filter(m => m !== name) }))} />{name}</label>;
                    })}</div>
                    <label htmlFor="codex-default" className="block text-sm">默认 Codex 模型</label>
                    <ModelPicker id="codex-default" fullWidth catalog={draft.codexModels} value={draft.defaultCodexModel ?? ""} onChange={defaultCodexModel => setDraft({ ...draft, defaultCodexModel })} />
                </> : <p className="text-sm text-muted-foreground">升级云端 API 后可配置 Codex。</p>}
            </section>
            <section aria-label="生成偏好" className="generation-workspace-controls space-y-6 border-t border-border pt-6">
                <h2 className="text-base font-semibold">生成偏好</h2>
                <GenerationPreferences value={{ ...draft.defaults, systemPrompt: draft.defaults.systemPrompt ?? draft.defaults.textSystemPrompt }}
                    onChange={(key, value) => setDraft(current => current && { ...current, defaults: { ...current.defaults, [key]: value } })}
                    onOptionsChange={(category, options) => setDraft(current => current && { ...current, defaults: { ...current.defaults, generationOptions: { ...current.defaults.generationOptions, [category]: options } } })}
                    renderModel={({ id, key, capability }) => key === "layerSplitModel" && !supportsLayerSplitModel
                        ? <output id={id} className="block text-sm text-muted-foreground">升级云端 API 后可设置拆分模型</output>
                        : <ModelPicker id={id} fullWidth
                            catalog={draft.models.filter(model => model.capability === capability && draft.enabledModels.includes(model.name)).map(model => model.name)}
                            value={draft.defaults[key]} onChange={value => setDraft(current => current && { ...current, defaults: { ...current.defaults, [key]: value } })} />} />
            </section>
        </>}
        </fieldset>
    </section>;
}
