import {useState} from "react";
import {adminRequest} from "../../services/cloud/admin";
import {getCloudWeb} from "../../services/cloud/runtime";
import {pruneSystemModels,type SystemChannelConfig,type SystemChannelSnapshot,type SystemPreferences,type SystemModel} from "../../services/cloud/system-channel-types";
import {Button,Field,Input,Status,fieldClass,useAction,useCloudQuery} from "./ui";
const labels:Record<keyof SystemPreferences,string>={imageModel:"默认图片模型",videoModel:"默认视频模型",textModel:"默认文本模型",audioModel:"默认音频模型",quality:"图片质量",size:"图片比例",background:"背景",count:"图片数量",canvasImageCount:"画布图片数量",videoSeconds:"视频时长",vquality:"视频分辨率",videoGenerateAudio:"视频生成音频",videoWatermark:"视频水印",videoMode:"视频模式",audioVoice:"音色",audioFormat:"音频格式",audioSpeed:"语速",audioInstructions:"音频指令",reasoningEffort:"推理强度",nodeRegenerateBehavior:"节点重新生成行为",streamText:"流式文本",returnBase64:"返回 Base64",imageSystemPrompt:"图片系统提示词",videoSystemPrompt:"视频系统提示词",textSystemPrompt:"文本系统提示词"};
export function SystemChannelPage({modelsOnly=false}:{modelsOnly?:boolean}){
    const query=useCloudQuery<SystemChannelSnapshot>("/admin/system-channel");
    return <section className="space-y-4"><h1>{modelsOnly?"系统渠道模型":"系统渠道配置"}</h1><Status {...query}/><Button variant="outline" onClick={query.refresh}>重新加载</Button>{query.data?<ChannelEditor key={query.data.revision} snapshot={query.data} modelsOnly={modelsOnly} refresh={query.refresh}/>:null}</section>;
}
function ChannelEditor({snapshot,modelsOnly,refresh}:{snapshot:SystemChannelSnapshot;modelsOnly:boolean;refresh:()=>void}){
    const [draft,setDraft]=useState<SystemChannelConfig>(snapshot.data),[name,setName]=useState("");
    const {busy,run}=useAction(refresh);
    const updateModels=(models:SystemModel[])=>setDraft(current=>pruneSystemModels({...current,models}));
    return <form className="space-y-4" onSubmit={e=>{e.preventDefault();void run(async()=>{await adminRequest("/system-channel",{data:pruneSystemModels(draft),revision:snapshot.revision},"PATCH");await getCloudWeb()?.systemChannelChanged?.();});}}><fieldset disabled={busy} className="space-y-4">
        {modelsOnly?<><div className="flex items-end gap-2"><Field label="模型名称"><Input value={name} onChange={e=>setName(e.target.value)}/></Field><Button type="button" disabled={!name.trim()||draft.models.some(model=>model.name===name.trim())} onClick={()=>{updateModels([...draft.models,{name:name.trim(),capability:"text"}]);setName("");}}>添加模型</Button></div>
            {draft.models.map(model=><details key={model.name} className="space-y-3 rounded-xl border border-border p-4"><summary>{model.name} · {model.capability}</summary><Field label="模型能力"><select className={fieldClass} value={model.capability} onChange={e=>updateModels(draft.models.map(item=>item.name===model.name?{...item,capability:e.target.value as SystemModel["capability"]}:item))}>{[["text","文本"],["image","图片"],["video","视频"],["audio","音频"]].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></Field><Field label="调用脚本"><textarea spellCheck={false} rows={16} className={`${fieldClass} font-mono`} value={model.script||""} onChange={e=>updateModels(draft.models.map(item=>item.name===model.name?{...item,script:e.target.value||undefined}:item))}/></Field><Button type="button" variant="destructive" onClick={()=>updateModels(draft.models.filter(item=>item.name!==model.name))}>移除模型</Button></details>)}<p className="text-sm text-muted-foreground">移除模型或更改能力会清除无效的开放项与默认模型；保存后生效。</p></>:<>
            <h2>开放模型</h2><div className="flex flex-wrap gap-4">{draft.models.map(model=><label key={model.name}><input type="checkbox" checked={draft.enabledModels.includes(model.name)} onChange={e=>setDraft(pruneSystemModels({...draft,enabledModels:e.target.checked?[...draft.enabledModels,model.name]:draft.enabledModels.filter(name=>name!==model.name)}))}/> {model.name}</label>)}</div>
            <div className="grid gap-4 md:grid-cols-2">{(Object.keys(draft.defaults) as (keyof SystemPreferences)[]).map(key=>{
                const value=draft.defaults[key];
                const set=(value:string|boolean)=>setDraft(current=>({...current,defaults:{...current.defaults,[key]:value}}));
                if(typeof value==="boolean")return <label key={key}><input type="checkbox" checked={value} onChange={e=>set(e.target.checked)}/> {labels[key]}</label>;
                if(key.endsWith("Model"))return <Field key={key} label={labels[key]}><select className={fieldClass} value={value} onChange={e=>set(e.target.value)}><option value="">未指定</option>{draft.models.filter(model=>`${model.capability}Model`===key&&draft.enabledModels.includes(model.name)).map(model=><option key={model.name}>{model.name}</option>)}</select></Field>;
                if(key==="reasoningEffort"||key==="nodeRegenerateBehavior")return <Field key={key} label={labels[key]}><select className={fieldClass} value={value} onChange={e=>set(e.target.value)}>{(key==="reasoningEffort"?["auto","low","medium","high","xhigh"]:["new-node","overwrite"]).map(value=><option key={value}>{value}</option>)}</select></Field>;
                return <Field key={key} label={labels[key]}>{key.endsWith("Prompt")||key==="audioInstructions"?<textarea className={fieldClass} rows={4} value={value} onChange={e=>set(e.target.value)}/>:<Input value={value} onChange={e=>set(e.target.value)}/>}</Field>;
            })}</div>
        </>}
        <Button type="submit">保存系统渠道</Button>
    </fieldset></form>;
}
