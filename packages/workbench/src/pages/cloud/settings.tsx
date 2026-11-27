import {adminRequest,uploadPublicFile,type SiteSettings} from "../../services/cloud/admin";
import {libraryNames} from "./library";
import {Button,Field,Input,Json,Status,fieldClass,useAction,useCloudQuery} from "./ui";
export function SettingsPage(){
    const query=useCloudQuery<{data:SiteSettings;revision:number}>("/admin/settings");
    const audit=useCloudQuery<{items:{id:string;username:string;action:string;target:string;summary:unknown;created_at:string}[]}>("/admin/audit");
    const {busy,run}=useAction(()=>{query.refresh();audit.refresh();});
    const settings=query.data?.data;
    return <section className="space-y-4"><h1>站点与权限配置</h1><Status {...query}/><Button variant="outline" onClick={()=>{query.refresh();audit.refresh();}}>重新加载</Button>
        {settings?<form key={query.data!.revision} className="max-w-3xl space-y-4" onSubmit={e=>{e.preventDefault();const values=new FormData(e.currentTarget);void run(()=>adminRequest("/settings",{revision:query.data!.revision,data:{...settings,siteName:String(values.get("siteName")),description:String(values.get("description")),logoUrl:String(values.get("logoUrl")),announcement:String(values.get("announcement")),publicLibraryNavigationVisible:values.has("publicLibraryNavigationVisible"),hidePrivateChannels:values.has("hidePrivateChannels"),userCloudStorageEnabled:values.has("userCloudStorageEnabled"),defaultStorageBytes:Number(values.get("defaultStorageBytes")),promptSyncMinutes:Number(values.get("promptSyncMinutes")),publicContent:Object.fromEntries(Object.keys(libraryNames).map(key=>[key,values.has(key)]))}},"PATCH"));}}><fieldset className="space-y-4" disabled={busy}>
            <Field label="站点名称"><Input name="siteName" required defaultValue={settings.siteName}/></Field><Field label="站点简介"><textarea className={fieldClass} name="description" defaultValue={settings.description}/></Field><Field label="Logo 地址"><Input name="logoUrl" defaultValue={settings.logoUrl}/></Field>
            <Field label="上传 Logo"><input type="file" accept="image/*" onChange={e=>{const file=e.target.files?.[0],form=e.currentTarget.form;e.target.value="";if(file)void run(async()=>{const result=await uploadPublicFile(file);const input=form?.elements.namedItem("logoUrl");if(input instanceof HTMLInputElement)input.value=result.url;},false);}}/></Field>
            <Field label="公告"><textarea className={fieldClass} name="announcement" defaultValue={settings.announcement}/></Field>
            <label className="block"><input name="hidePrivateChannels" type="checkbox" defaultChecked={settings.hidePrivateChannels}/> 对普通用户隐藏私人渠道配置</label><label className="block"><input name="userCloudStorageEnabled" type="checkbox" defaultChecked={settings.userCloudStorageEnabled}/> 启用用户云端存储</label><p className="text-sm text-muted-foreground">关闭后暂停用户云同步和媒体传输，已有云数据与本地数据保留。</p>
            <label className="block"><input name="publicLibraryNavigationVisible" type="checkbox" defaultChecked={settings.publicLibraryNavigationVisible === true}/> 显示公共库导航入口</label><p className="text-sm text-muted-foreground">默认隐藏。仅控制侧栏入口，公共库直接链接和已开放的公共内容仍可使用。</p>
            <Field label="默认云存储额度（字节）"><Input required type="number" min="1" step="1" name="defaultStorageBytes" defaultValue={settings.defaultStorageBytes}/></Field>
            <Field label="服务端提示词同步周期"><select className={fieldClass} name="promptSyncMinutes" defaultValue={settings.promptSyncMinutes}>{[[0,"关闭"],[30,"每 30 分钟"],[60,"每小时"],[360,"每 6 小时"],[1440,"每天"]].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></Field>
            <div className="flex flex-wrap gap-4">{Object.entries(libraryNames).map(([key,label])=><label key={key}><input name={key} type="checkbox" defaultChecked={settings.publicContent[key as keyof typeof libraryNames]}/> 开放公共{label}</label>)}</div><Button>保存站点配置</Button>
        </fieldset></form>:null}
        <h2>管理操作审计</h2><Status {...audit}/>{audit.data?.items.map(item=><details className="rounded-lg border border-border p-3" key={item.id}><summary>{new Date(item.created_at).toLocaleString()} · {item.username} · {item.action} · {item.target}</summary><Json value={item.summary}/></details>)}
    </section>;
}
