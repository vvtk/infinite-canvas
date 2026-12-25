import {NavLink,Navigate,Route,Routes} from "react-router-dom";
import {cloudSessionKey,getCloudWeb,useCloudSession} from "../../services/cloud/runtime";
import {LibraryPage,libraryNames} from "./library";
import AdminLibraryPage from "./admin-library";
import {FeedbackPage} from "./feedback";
import {LogsPage} from "./logs";
import {SettingsPage} from "./settings";
import {SourcesPage} from "./sources";
import {StoragePage} from "./storage";
import {SystemChannelPage} from "./system-channel";
import {UsersPage} from "./users";
import AdminLayout from "../../layouts/admin-layout";
import type {UserLayoutSiteProps} from "../../layouts/user-layout";
import type {ResourceKind} from "../../services/cloud/admin";
export {initializeCloudWeb} from "../../services/cloud/runtime";
export type {CloudWebAdapter,CloudSession} from "../../services/cloud/runtime";
const kinds=Object.keys(libraryNames) as ResourceKind[];
function PublicNavigation({items}:{items:string[][]}){
    return <nav aria-label="云功能导航" className="flex flex-wrap gap-2 border-b border-border pb-3">{items.map(([path,label])=><NavLink key={path} to={`/library/${path}`} end className={({isActive})=>`rounded-md px-3 py-2 text-sm hover:bg-accent ${isActive?'bg-accent text-accent-foreground':'text-muted-foreground'}`}>{label}</NavLink>)}</nav>;
}
/** 在云 Web 宿主的 /admin/* 路由挂载后台专用布局。 */
export function CloudAdminFeature(site: UserLayoutSiteProps){
    const session=useCloudSession();
    if(!getCloudWeb())return <p>此功能仅在云 Web 模式开放。</p>;
    if(!session?.userId||!session.admin)return <Navigate to="/" replace/>;
    return <Routes key={cloudSessionKey()}>
        <Route element={<AdminLayout {...site} />}>
            <Route index element={<Navigate to="/admin/users" replace />} />
            <Route path="users" element={<UsersPage />} />
            <Route path="compute-logs" element={<LogsPage key="compute" />} />
            <Route path="feedback" element={<FeedbackPage />} />
            <Route path="ai-logs" element={<LogsPage key="ai" details />} />
            {kinds.map(kind => <Route key={kind} path={kind} element={<AdminLibraryPage key={kind} kind={kind} />} />)}
            <Route path="sources" element={<SourcesPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="storage" element={<StoragePage />} />
            <Route path="system-channel" element={<SystemChannelPage key="system-channel" />} />
            <Route path="system-channel-models" element={<SystemChannelPage key="system-channel-models" modelsOnly />} />
            <Route path="*" element={<p>管理页面不存在。</p>} />
        </Route>
    </Routes>;
}
/** 在云 Web 宿主的 /library/* 路由挂载，访客可浏览已公开内容。 */
export function CloudPublicFeature(){
    useCloudSession();
    if(!getCloudWeb())return <p>此功能仅在云 Web 模式开放。</p>;
    return <div key={cloudSessionKey()} className="space-y-5 bg-background p-4 text-foreground"><PublicNavigation items={kinds.map(kind=>[kind,`公共${libraryNames[kind]}`])}/><Routes><Route index element={<Navigate to="/library/prompts" replace/>}/>{kinds.map(kind=><Route key={kind} path={kind} element={<LibraryPage key={kind} kind={kind}/>}/>)}<Route path="*" element={<p>公共库页面不存在。</p>}/></Routes></div>;
}
export default CloudAdminFeature;
