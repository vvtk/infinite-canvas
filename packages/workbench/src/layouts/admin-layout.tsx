import { useState } from "react";
import { NavLink, Navigate, Outlet, useLocation } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { BookOpen, FileText, HardDrive, Image, LoaderCircle, Menu, MessageSquareText, Rss, ScrollText, Settings2, Users, Workflow, Zap } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@workbench/components/ui/sheet";
import UserLayout, { type UserLayoutSiteProps } from "./user-layout";
import { adminRequest } from "../services/cloud/admin";
import { CloudError } from "../features/llmroam/api";
import { useUserStore } from "../features/llmroam/session";
import { isSuperAdminRole } from "../../../../shared/roles";

const menus = [
    {path:"users",label:"用户管理",icon:Users},{path:"compute-logs",label:"算力日志",icon:Zap},
    {path:"feedback",label:"需求反馈",icon:MessageSquareText},
    {path:"ai-logs",label:"AI 日志",icon:ScrollText},{path:"prompts",label:"提示词管理",icon:FileText},
    {path:"sources",label:"提示词来源",icon:Rss},
    {path:"tutorials",label:"教程中心管理",icon:BookOpen},{path:"skills",label:"Skill 管理",icon:Workflow},
    {path:"assets",label:"素材库",icon:Image},{path:"settings",label:"系统配置",icon:Settings2},
    {path:"storage",label:"存储管理",icon:HardDrive},
    {path:"system-channel",label:"系统渠道配置",icon:Settings2},{path:"system-channel-models",label:"系统渠道模型",icon:Zap},
];
const superAdminPaths = new Set(["settings", "storage", "system-channel", "system-channel-models"]);

function AdminMenu({ items, folded = false, onSelect }: { items: typeof menus; folded?: boolean; onSelect?: () => void }) {
    return <nav aria-label="管理后台导航" className={cn("space-y-1 p-3", folded && "px-2")}>
        {items.map(({ path, label, icon: Icon }) => <NavLink
            key={path}
            to={`/admin/${path}`}
            end
            onClick={onSelect}
            title={folded ? label : undefined}
            className={({ isActive }) => cn(
                "flex min-w-0 items-center gap-3 rounded-xl px-4 py-3 text-sm transition-colors",
                folded && "justify-center px-0",
                isActive ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
        ><Icon className="size-4 shrink-0" aria-hidden /><span className={folded ? "sr-only" : "truncate"}>{label}</span></NavLink>)}
    </nav>;
}

function AdminMenuDrawer({ items }: { items: typeof menus }) {
    const [open, setOpen] = useState(false);
    return <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
            <Button variant="ghost" size="icon" className="shrink-0" aria-label="打开管理菜单"><Menu className="size-4" /></Button>
        </SheetTrigger>
        <SheetContent side="left" aria-describedby={undefined} className="gap-0">
            <SheetHeader className="pr-12"><SheetTitle>管理后台</SheetTitle></SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto"><AdminMenu items={items} onSelect={() => setOpen(false)} /></div>
        </SheetContent>
    </Sheet>;
}

export default function AdminLayout(site: UserLayoutSiteProps) {
    const { pathname } = useLocation();
    const accountId = useUserStore(state => state.user?.id);
    const role = useUserStore(state => state.user?.role);
    const isSuperAdmin = isSuperAdminRole(role);
    const visibleMenus = menus.filter(menu => isSuperAdmin || !superAdminPaths.has(menu.path));
    const permission = useQuery({
        queryKey: ["admin", "permission", accountId, pathname],
        queryFn: ({ signal }) => adminRequest<{ userId: string }>("/session", undefined, "GET", signal),
        retry: false,
        staleTime: 0,
        refetchOnMount: "always",
        refetchOnWindowFocus: true,
        placeholderData: keepPreviousData,
    });

    if (permission.error instanceof CloudError && [401, 403].includes(permission.error.status)) {
        return <Navigate to="/" replace />;
    }
    const currentPath = pathname.replace(/^\/admin\/?/i, "").split("/")[0].toLowerCase();
    if (!permission.isPending && !permission.error && !isSuperAdmin && superAdminPaths.has(currentPath)) {
        return <Navigate to="/admin/users" replace />;
    }

    const showMenu = !permission.isPending && !permission.error;
    const loading = <div className="flex h-full items-center justify-center">
        <LoaderCircle className="size-5 animate-spin" role="status" aria-label="正在检查后台权限" />
    </div>;
    let content = loading;
    if (permission.error) {
        content = <section className="space-y-3">
            <div role="alert" className="text-destructive">
                <h1 className="font-medium">管理后台暂时不可用</h1>
                <p className="text-sm">{permission.error.message}</p>
            </div>
            <Button variant="outline" onClick={() => void permission.refetch()}>重试</Button>
        </section>;
    } else if (showMenu && !permission.isPlaceholderData) {
        content = <Outlet key={accountId} />;
    }

    return <UserLayout {...site} adminNavigation={{
        sidebar: ({ folded }) => showMenu && <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto">
            {!folded && <div className="px-7 pt-2 text-xs font-medium tracking-wider text-muted-foreground">管理后台</div>}
            <AdminMenu items={visibleMenus} folded={folded} />
        </div>,
        mobile: showMenu && <AdminMenuDrawer items={visibleMenus} />,
    }}>
        <main className="h-full min-h-0 overflow-auto p-4 md:p-6 lg:p-8">{content}</main>
    </UserLayout>;
}
