import { PluginPageView } from "@infinite-canvas/workbench/components/plugins/plugin-contributions";
import { useEffect } from "react";
import { createBrowserRouter, Link, Navigate, Outlet, useLocation, useMatch, useNavigate, useOutletContext } from "react-router-dom";
import { toast } from "sonner";

import { AnalyticsTracker } from "@/components/layout/analytics-tracker";
import { workbenchMessageOptions } from "@infinite-canvas/workbench/components/ui/sonner";
import UserLayout, { type UserLayoutSiteProps } from "@infinite-canvas/workbench/layouts/user-layout";
import ProjectsPage from "@infinite-canvas/workbench/pages/projects";
import AssetsPage from "@infinite-canvas/workbench/pages/assets";
import CanvasPage from "@infinite-canvas/workbench/pages/canvas";
import CanvasWorkflowPage from "@infinite-canvas/workbench/pages/canvas/workflow-editor";
import CanvasProjectPage from "@infinite-canvas/workbench/pages/canvas/project";
import CreatePage from "@infinite-canvas/workbench/pages/create";
import CreateHistoryPage from "@infinite-canvas/workbench/pages/create/history";
import HomePage from "@infinite-canvas/workbench/pages/home";
import NotFound from "@infinite-canvas/workbench/pages/not-found";
import PromptsPage from "@infinite-canvas/workbench/pages/prompts";

import { CloudAdminFeature, CloudPublicFeature } from "@infinite-canvas/workbench/pages/cloud";
import { useCloudSession } from "@infinite-canvas/workbench/services/cloud/runtime";
import { privateChannelsRestricted, useSiteSettings } from "@infinite-canvas/workbench/services/site-settings";
import { openAccountSettings, parseAccountSettingsSection } from "@infinite-canvas/workbench/llmroam/ui";
import { AccountDataPage } from "./cloud-data";
import { NavigationContext } from "@infinite-canvas/workbench/constant/navigation-tools";
import { siteNavigationTools } from "./navigation";
import { CANVAS_CLOUD_ENABLED } from "./constant/runtime-config";

type SiteOptions = UserLayoutSiteProps;

const loginErrors = new Map([
    ["access_denied", "已取消授权，请重新登录并允许授权"],
    ["invalid_grant", "授权已失效，请重新发起登录"],
    ["rate_limited", "授权请求过于频繁，请稍后重试"],
    ["service_unavailable", "授权服务暂时不可用，请联系管理员检查后端授权日志"],
    ["provider_incompatible", "授权服务版本不兼容，请联系管理员更新配套 LLMRoam 授权服务"],
    ["callback_failed", "登录状态校验失败或流程已过期，请重新发起登录"],
]);

function WebLayout() {
    const { pathname, search, hash, state } = useLocation();
    const adminRoute = useMatch("/admin/*");
    const workflowRoute = useMatch("/canvas/workflow/:id");
    const navigate = useNavigate();
    const session = useCloudSession();
    const settings = useSiteSettings((state) => state.settings);
    const hidePrivateChannels = useSiteSettings((state) => privateChannelsRestricted(state, session?.admin));
    useEffect(() => {
        if (!CANVAS_CLOUD_ENABLED || pathname === "/account") return;
        const params = new URLSearchParams(search);
        const error = params.get("auth_error");
        if (error === null) return;
        params.delete("auth_error");
        void navigate({ pathname, search: params.toString(), hash }, { replace: true, state });
        toast.error(loginErrors.get(error) ?? "授权未完成，请重试", { ...workbenchMessageOptions.error, id: "llmroam-login-error" });
    }, [pathname, search, hash, state, navigate]);
    const siteName = settings?.siteName?.trim() || "无限画布";
    useEffect(() => { if (CANVAS_CLOUD_ENABLED) document.title = siteName; }, [siteName]);
    const logo = settings?.logoUrl;
    const brand = settings && <Link to="/" className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-base font-medium tracking-tight">
        {logo && (/^https?:\/\//i.test(logo) || /^\/api\/library\/media\/[\w-]+$/.test(logo)) ? <img src={logo} alt="" className="size-5 object-contain" /> : <span className="size-5 bg-current" style={{ mask: "url(/logo.svg) center / contain no-repeat" }} />}{siteName}
    </Link>;
    const options: SiteOptions = {
        brand, notice: settings?.announcement,
        hidePrivateChannels,
    };
    const content = <><AnalyticsTracker /><Outlet context={options} /></>;
    return <NavigationContext.Provider value={siteNavigationTools(settings?.publicLibraryNavigationVisible === true)}>
        {CANVAS_CLOUD_ENABLED && (adminRoute || workflowRoute) ? content : <UserLayout brand={brand} notice={options.notice} hidePrivateChannels={options.hidePrivateChannels}>{content}</UserLayout>}
    </NavigationContext.Provider>;
}

function AdminRoute() {
    const { brand, notice, hidePrivateChannels } = useOutletContext<SiteOptions>();
    return <CloudAdminFeature brand={brand} notice={notice} hidePrivateChannels={hidePrivateChannels} />;
}

function AccountRedirect() {
    const { hash, search } = useLocation();
    const navigate = useNavigate();
    useEffect(() => {
        const params = new URLSearchParams(search);
        const section = parseAccountSettingsSection(hash) ?? (params.get("section") === "usage" ? "usage" : undefined);
        params.delete("section");
        void navigate({ pathname: "/", search: params.toString() }, { replace: true });
        openAccountSettings(section);
    }, [hash, search, navigate]);
    return null;
}

export const router = createBrowserRouter([
    {
        element: <WebLayout />,
        children: [
            { path: "/extensions/:pageId", element: <PluginPageView /> },
            { path: "/", element: <HomePage /> },
            { path: "/create/history", element: <CreateHistoryPage /> },
            { path: "/create", element: <CreatePage /> },
            { path: "/video", element: <Navigate to="/create?type=video" replace /> },
            { path: "/projects/:id?", element: <ProjectsPage /> },
            { path: "/assets", element: <AssetsPage /> },
            { path: "/prompts", element: <PromptsPage /> },
            { path: "/canvas", element: <CanvasPage /> },
            { path: "/canvas/:id", element: <CanvasProjectPage /> },
            ...(CANVAS_CLOUD_ENABLED ? [
                { path: "/account", element: <AccountRedirect /> },
                { path: "/account/data", element: <AccountDataPage /> },
                { path: "/canvas/workflow/new", element: <CanvasWorkflowPage /> },
                { path: "/canvas/workflow/:id", element: <CanvasWorkflowPage /> },
                { path: "/admin/*", element: <AdminRoute /> },
                { path: "/library/*", element: <div className="h-full overflow-auto"><CloudPublicFeature /></div> },
            ] : []),
            { path: "*", element: <NotFound /> },
        ],
    },
]);
