import {useState} from "react";
import {Badge} from "@infinite-canvas/plugin-sdk/ui/badge";
import {Switch} from "@infinite-canvas/plugin-sdk/ui/switch";
import {Textarea} from "@infinite-canvas/plugin-sdk/ui/textarea";
import {AdminConfirm,AdminDrawer,AdminTable} from "./admin-controls";
import {Button,Field,Input,Status} from "./ui";
import {LogOut,Pencil,RefreshCw,Search,UserRound} from "lucide-react";
import {adminRequest,type AdminUser} from "../../services/cloud/admin";
import {storageBytes as formatBytes} from "../../services/cloud/storage";
import {useAdminList} from "./use-admin-list";
import {roleLabel,USER_ROLE} from "../../../../../shared/roles";

export function UsersPage(){
    const {keyword,setKeyword,search,query,refresh,mutate,busy}=useAdminList<AdminUser>("/users");
    const [editing,setEditing]=useState<AdminUser|null>(null);
    const [revoking,setRevoking]=useState<AdminUser|null>(null);
    const open=(user:AdminUser)=>setEditing(user);
    const save=async(form:HTMLFormElement)=>{
        if(!editing)return;
        const values=new FormData(form),quota=String(values.get("storageGiB")??"");
        if(await mutate(()=>adminRequest(`/users/${encodeURIComponent(editing.id)}`,{
            enabled:values.has("enabled"),note:String(values.get("note")??""),
            storageBytes:quota===""?null:Math.round(Number(quota)*1024**3),
        },"PATCH")))setEditing(null);
    };
    return <div className="space-y-5">
        <section className="rounded-2xl bg-card p-5"><label htmlFor="admin-user-keyword" className="mb-2 block text-sm font-medium">关键词</label><form className="flex flex-wrap gap-2" onSubmit={event=>{event.preventDefault();search(keyword);}}><Input id="admin-user-keyword" className="w-80 max-w-full" placeholder="搜索用户名、昵称或用户 ID" value={keyword} onChange={event=>setKeyword(event.target.value)}/><Button><Search/>查询</Button><Button type="button" variant="outline" onClick={()=>{setKeyword("");search("");}}>重置</Button></form></section>
        <section className="rounded-2xl bg-card p-5"><div className="mb-5 flex items-center justify-between"><h1 className="text-base font-semibold">用户列表 <span className="ml-2 text-xs font-normal text-muted-foreground">{query.data?.items.length??0} 人</span></h1><Button variant="ghost" size="icon" onClick={refresh} aria-label="刷新用户列表"><RefreshCw/></Button></div>
        <Status {...query}/>
        <AdminTable rowKey={user=>user.id} items={query.data?.items??[]} minWidth="min-w-[1100px]" unit="人" columns={[
            {title:"用户",key:"user",render:(_,user)=><div className="flex items-center gap-3"><span className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-full bg-muted">{user.profile.avatarUrl?<img src={user.profile.avatarUrl} alt="" className="size-full object-cover"/>:<UserRound className="size-4"/>}</span><div><div className="font-medium">{user.profile.displayName||user.profile.username}</div><div className="text-xs text-muted-foreground">{user.profile.username} · {user.profile.displayId||user.id}</div></div></div>},
            {title:"角色",render:(_,user)=><Badge variant={user.profile.role===USER_ROLE.SUPER_ADMIN?"secondary":user.profile.role===USER_ROLE.ADMIN?"default":"outline"}>{roleLabel(user.profile.role)}</Badge>},
            {title:"状态",render:(_,user)=><Badge variant={user.enabled?"secondary":"destructive"}>{user.enabled?"正常":"禁用"}</Badge>},
            {title:"最近同步余额",render:(_,user)=><span title={user.profile_updated_at?`同步于 ${new Date(user.profile_updated_at).toLocaleString()}`:"尚未同步"}>{user.profile.points?.toLocaleString()??"—"}</span>},
            {title:"云存储",render:(_,user)=><span className="text-xs tabular-nums">{user.usedBytes===0?"0 B":formatBytes(user.usedBytes)} / {formatBytes(user.quotaBytes)}</span>},
            {title:"最近登录",render:(_,user)=>user.last_login_at?new Date(user.last_login_at).toLocaleString():"—"},
            {title:"操作",render:(_,user)=><div className="flex gap-2"><Button variant="ghost" size="icon" disabled={busy} aria-label="编辑用户" onClick={()=>open(user)}><Pencil/></Button><Button variant="ghost" size="icon" disabled={busy} aria-label="清除用户会话" onClick={()=>setRevoking(user)}><LogOut/></Button></div>},
        ]}/></section>
        <AdminDrawer title="编辑本站用户" open={!!editing} onClose={()=>setEditing(null)}>
            {editing&&<form key={editing.id} className="space-y-4" onSubmit={event=>{event.preventDefault();void save(event.currentTarget);}}>
                <fieldset disabled={busy} className="space-y-4">
                    <label className="flex items-center gap-2"><Switch name="enabled" defaultChecked={editing.enabled}/>允许访问本站</label>
                    <Field label="管理员备注"><Textarea name="note" rows={4} defaultValue={editing.note}/></Field>
                    <Field label="个人云存储额度（GiB）"><Input name="storageGiB" type="number" step="any" min={1/1024**3} defaultValue={editing.storage_bytes===null?"":Number(editing.storage_bytes)/1024**3} placeholder="使用系统默认值"/></Field>
                    <p className="text-xs text-muted-foreground">留空使用系统默认额度。降低额度保留已有数据，超额后不能增加云存储占用。</p>
                    <Button>保存</Button>
                </fieldset>
            </form>}
        </AdminDrawer>
        <AdminConfirm title="清除此用户的全部登录会话？" description="该用户需要重新授权登录，已保存的数据保留。" open={!!revoking} busy={busy} onClose={()=>setRevoking(null)} onConfirm={async()=>{
            if(revoking&&await mutate(()=>adminRequest(`/users/${encodeURIComponent(revoking.id)}/revoke-sessions`,{})))setRevoking(null);
        }}/>
    </div>;
}
