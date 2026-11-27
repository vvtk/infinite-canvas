import {useState} from "react";
import {toast as message} from "sonner";
import {useQuery,useQueryClient} from "@tanstack/react-query";
import {Switch} from "@infinite-canvas/plugin-sdk/ui/switch";
import {Textarea} from "@infinite-canvas/plugin-sdk/ui/textarea";
import {AdminTable} from "./admin-controls";
import {Button,Field,Input,Status,fieldClass,useAction} from "./ui";
import {cloudSessionKey} from "../../services/cloud/runtime";
import {adminRequest,uploadPublicFile,type SiteSettings} from "../../services/cloud/admin";
const GiB=1024**3;
export function SettingsPage(){
    const account=cloudSessionKey();
    const client=useQueryClient();
    const query=useQuery({queryKey:["admin","settings",account],queryFn:()=>adminRequest<{data:SiteSettings;revision:number}>("/settings")});
    const audit=useQuery({queryKey:["admin","audit",account],queryFn:()=>adminRequest<{items:Array<{id:string;username:string;action:string;target:string;summary:unknown;created_at:string}>}>("/audit")});
    return <div className="space-y-5">
        <section className="rounded-2xl bg-card p-6">
            <h1 className="mb-6 font-semibold">系统配置</h1>
            <Status loading={query.isPending} error={query.error?.message}/>
            {query.error&&<Button variant="outline" onClick={()=>void query.refetch()}>重试</Button>}
            {query.data&&<SettingsForm key={query.data.revision} settings={query.data.data} revision={query.data.revision} onSaved={()=>{
                window.dispatchEvent(new Event("canvas:site-settings-changed"));
                for(const queryKey of [["prompts"],["side-panel-prompts"],["library","prompt-sources"]]){
                    void client.invalidateQueries({queryKey});
                }
                void query.refetch();void audit.refetch();
            }}/>}
        </section>
        <section className="rounded-2xl bg-card p-6">
            <h2 className="mb-5 font-semibold">管理操作记录</h2>
            <Status loading={audit.isPending} error={audit.error?.message}/>
            <AdminTable rowKey={row=>row.id} items={audit.data?.items??[]} minWidth="min-w-[720px]" columns={[
                {title:"操作者",render:(_,row)=>row.username},{title:"操作",render:(_,row)=>row.action},
                {title:"对象",render:(_,row)=><span className="block max-w-48 truncate" title={row.target}>{row.target}</span>},
                {title:"时间",render:(_,row)=>new Date(row.created_at).toLocaleString()},
                {title:"变更摘要",render:(_,row)=><span className="block max-w-64 truncate" title={JSON.stringify(row.summary)}>{JSON.stringify(row.summary)}</span>},
            ]}/>
        </section>
    </div>;
}

const publicContentLabels={prompts:"提示词",tutorials:"教程中心",skills:"公共 Skill",assets:"公共素材"};
const syncOptions=[[0,"关闭"],[30,"每 30 分钟"],[60,"每小时"],[360,"每 6 小时"],[1440,"每天"]] as const;
function SettingsForm({settings,revision,onSaved}:{settings:SiteSettings;revision:number;onSaved:()=>void}){
    const [logoUrl,setLogoUrl]=useState(settings.logoUrl),[uploading,setUploading]=useState(false);
    const {busy,run}=useAction(onSaved);
    const save=(form:HTMLFormElement)=>{
        const values=new FormData(form);
        return run(()=>adminRequest("/settings",{revision,data:{
            ...settings,logoUrl,siteName:String(values.get("siteName")??"").trim(),
            description:String(values.get("description")??""),announcement:String(values.get("announcement")??""),
            hidePrivateChannels:values.has("hidePrivateChannels"),userCloudStorageEnabled:values.has("userCloudStorageEnabled"),
            publicLibraryNavigationVisible:values.has("publicLibraryNavigationVisible"),
            publicContent:Object.fromEntries(Object.keys(publicContentLabels).map(key=>[key,values.has(key)])),
            defaultStorageBytes:Math.round(Number(values.get("storageGiB"))*GiB),promptSyncMinutes:Number(values.get("promptSyncMinutes")),
        }},"PATCH"),false).then(saved=>{if(saved)onSaved();});
    };
    return <form className="max-w-3xl" onSubmit={event=>{event.preventDefault();void save(event.currentTarget);}}>
        <fieldset className="space-y-4" disabled={busy||uploading}>
            <div className="grid gap-4 sm:grid-cols-2">
                <Field label="站点名称"><Input name="siteName" required defaultValue={settings.siteName}/></Field>
                <Field label="Logo 地址"><Input name="logoUrl" value={logoUrl} onChange={event=>setLogoUrl(event.target.value)}/></Field>
            </div>
            <Field label="上传 Logo"><Input type="file" accept="image/*" onChange={event=>{
                const file=event.target.files?.[0];event.target.value="";if(!file)return;
                setUploading(true);void uploadPublicFile(file).then(media=>setLogoUrl(media.url)).catch(error=>message.error(error.message)).finally(()=>setUploading(false));
            }}/></Field>
            <Field label="站点简介"><Textarea name="description" rows={2} defaultValue={settings.description}/></Field>
            <Field label="站点公告"><Textarea name="announcement" rows={3} defaultValue={settings.announcement}/></Field>
            <label className="flex items-center gap-2"><Switch name="hidePrivateChannels" defaultChecked={settings.hidePrivateChannels}/>隐藏私人渠道配置</label>
            <p className="text-xs text-muted-foreground">对访客和普通用户隐藏私人渠道配置及导入入口。保留已有模型和系统渠道，管理员仍可配置。</p>
            <label className="flex items-center gap-2"><Switch name="userCloudStorageEnabled" defaultChecked={settings.userCloudStorageEnabled}/>启用用户云端存储</label>
            <p className="text-xs text-muted-foreground">关闭后暂停用户云同步和媒体传输，已有数据保留。已签发的媒体链接按原有效期失效。</p>
            <div className="border-t border-border pt-4">
                <h2 className="mb-4 text-sm font-medium">公共内容展示</h2>
                <label className="mb-4 flex items-center gap-2"><Switch name="publicLibraryNavigationVisible" defaultChecked={settings.publicLibraryNavigationVisible}/>显示公共库导航入口</label>
                <div className="flex flex-wrap gap-6">{Object.entries(publicContentLabels).map(([key,label])=><label className="flex items-center gap-2" key={key}><Switch name={key} defaultChecked={settings.publicContent[key as keyof SiteSettings["publicContent"]]}/>{label}</label>)}</div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
                <div><Field label="默认云存储额度（GiB）"><Input name="storageGiB" type="number" min={1/GiB} step="any" required defaultValue={settings.defaultStorageBytes/GiB}/></Field><p className="mt-1 text-xs text-muted-foreground">默认 2 GiB。用户个人额度优先，降低额度保留已有数据。</p></div>
                <div><Field label="服务端提示词同步"><select name="promptSyncMinutes" className={fieldClass} defaultValue={settings.promptSyncMinutes}>{syncOptions.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></Field><p className="mt-1 text-xs text-muted-foreground">失败保留上次成功内容，在下一周期重试。</p></div>
            </div>
            <Button>保存配置</Button>
        </fieldset>
    </form>;
}
