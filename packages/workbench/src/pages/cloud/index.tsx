import {NavLink,Navigate,Route,Routes} from "react-router-dom";
import {cloudSessionKey,getCloudWeb,useCloudSession} from "../../services/cloud/runtime";
import {LibraryPage,libraryNames} from "./library";
import {LogsPage} from "./logs";
import {SettingsPage} from "./settings";
import {SourcesPage} from "./sources";
import {StoragePage} from "./storage";
import {SystemChannelPage} from "./system-channel";
import {UsersPage} from "./users";
import {Button,Status,useCloudQuery} from "./ui";
import type {ResourceKind} from "../../services/cloud/admin";
export {initializeCloudWeb} from "../../services/cloud/runtime";
export type {CloudWebAdapter,CloudSession} from "../../services/cloud/runtime";
const kinds=Object.keys(libraryNames) as ResourceKind[];
const adminMenus=[...[['users','用户权限'],['compute-logs','算力日志'],['ai-logs','AI 日志']],...kinds.map(kind=>[kind,`${libraryNames[kind]}管理`]),['sources','提示词来源'],['settings','站点配置'],['storage','存储备份'],['system-channel','系统渠道'],['system-channel-models','系统模型']];
function Navigation({items,basePath}:{items:string[][];basePath:"/admin"|"/library"}){
    return <nav aria-label="云功能导航" className="flex flex-wrap gap-2 border-b border-border pb-3">{items.map(([path,label])=><NavLink key={path} to={`${basePath}/${path}`} end className={({isActive})=>`rounded-md px-3 py-2 text-sm hover:bg-accent ${isActive?'bg-accent text-accent-foreground':'text-muted-foreground'}`}>{label}</NavLink>)}</nav>;
}
/** 在云 Web 宿主的 /admin/* 路由挂载，不修改宿主 shell。 */
export function CloudAdminFeature(){
    const session=useCloudSession();
    if(!getCloudWeb())return <p>此功能仅在云 Web 模式开放。</p>;
    if(!session?.userId||!session.admin)return <p role="alert">需要管理员权限。</p>;
    return <AdminContent key={cloudSessionKey()}/>;
}
function AdminContent(){
    const permission=useCloudQuery<{userId:string}>("/admin/session");
    if(permission.loading||permission.error)return <section className="space-y-3 p-4"><Status {...permission}/>{permission.error?<Button onClick={permission.refresh}>重试权限检查</Button>:null}</section>;
    return <div className="space-y-5 bg-background p-4 text-foreground"><Navigation items={adminMenus} basePath="/admin"/><Routes>
        <Route index element={<Navigate to="/admin/users" replace/>}/><Route path="users" element={<UsersPage/>}/>
        <Route path="compute-logs" element={<LogsPage/>}/><Route path="ai-logs" element={<LogsPage details/>}/>
        {kinds.map(kind=><Route key={kind} path={kind} element={<LibraryPage key={kind} kind={kind} admin/>}/>)}
        <Route path="sources" element={<SourcesPage/>}/><Route path="settings" element={<SettingsPage/>}/><Route path="storage" element={<StoragePage/>}/>
        <Route path="system-channel" element={<SystemChannelPage/>}/><Route path="system-channel-models" element={<SystemChannelPage modelsOnly/>}/>
        <Route path="*" element={<p>管理页面不存在。</p>}/>
    </Routes></div>;
}
/** 在云 Web 宿主的 /library/* 路由挂载，访客可浏览已公开内容。 */
export function CloudPublicFeature(){
    useCloudSession();
    if(!getCloudWeb())return <p>此功能仅在云 Web 模式开放。</p>;
    return <div key={cloudSessionKey()} className="space-y-5 bg-background p-4 text-foreground"><Navigation items={kinds.map(kind=>[kind,`公共${libraryNames[kind]}`])} basePath="/library"/><Routes><Route index element={<Navigate to="/library/prompts" replace/>}/>{kinds.map(kind=><Route key={kind} path={kind} element={<LibraryPage key={kind} kind={kind}/>}/>)}<Route path="*" element={<p>公共库页面不存在。</p>}/></Routes></div>;
}
export default CloudAdminFeature;
