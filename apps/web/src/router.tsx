import { PluginPageView } from "@infinite-canvas/workbench/components/plugins/plugin-contributions";
import { useEffect, useState } from "react";
import { createBrowserRouter, Link, Outlet, useLocation, useMatch, useNavigate, useOutletContext } from "react-router-dom";
import { toast } from "sonner";

import { AnalyticsTracker } from "@/components/layout/analytics-tracker";
import { workbenchMessageOptions } from "@infinite-canvas/workbench/components/ui/sonner";
import UserLayout, { type UserLayoutSiteProps } from "@infinite-canvas/workbench/layouts/user-layout";
import AssetsPage from "@infinite-canvas/workbench/pages/assets";
import CanvasPage from "@infinite-canvas/workbench/pages/canvas";
import CanvasProjectPage from "@infinite-canvas/workbench/pages/canvas/project";
import CreatePage from "@infinite-canvas/workbench/pages/create";
import CreateHistoryPage from "@infinite-canvas/workbench/pages/create/history";
import HomePage from "@infinite-canvas/workbench/pages/home";
import NotFound from "@infinite-canvas/workbench/pages/not-found";
import PromptsPage from "@infinite-canvas/workbench/pages/prompts";

import { CloudAdminFeature, CloudPublicFeature } from "@infinite-canvas/workbench/pages/cloud";
import { useCloudSession } from "@infinite-canvas/workbench/services/cloud/runtime";
import type { PublicSettings } from "@infinite-canvas/workbench/services/cloud/admin";
import { accountCloudAdapter } from "@infinite-canvas/workbench/llmroam";
import { AccountPage } from "@infinite-canvas/workbench/llmroam/ui";
import { AccountDataPage } from "./cloud-data";
import { NavigationContext } from "@infinite-canvas/workbench/constant/navigation-tools";
import { siteNavigationTools } from "./navigation";
import { CANVAS_CLOUD_ENABLED } from "./constant/runtime-config";

type SiteOptions = UserLayoutSiteProps & { syncDisabled?: boolean };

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
    const navigate = useNavigate();
    const session = useCloudSession();
    const [settings, setSettings] = useState<PublicSettings>();
    useEffect(() => {
        if (!CANVAS_CLOUD_ENABLED) return;
        const params = new URLSearchParams(search);
        const error = params.get("auth_error");
        if (error === null) return;
        params.delete("auth_error");
        void navigate({ pathname, search: params.toString(), hash }, { replace: true, state });
        toast.error(loginErrors.get(error) ?? "授权未完成，请重试", { ...workbenchMessageOptions.error, id: "llmroam-login-error" });
    }, [pathname, search, hash, state, navigate]);
    useEffect(() => {
        if (!CANVAS_CLOUD_ENABLED) return;
        const controller = new AbortController();
        const read = () => void accountCloudAdapter.request<PublicSettings>("/library/settings", undefined, "GET", controller.signal).then((next) => {
            if (!controller.signal.aborted) setSettings(next);
        }).catch(() => {});
        read();
        window.addEventListener("focus", read);
        window.addEventListener("canvas:site-settings-changed", read);
        return () => {
            controller.abort();
            window.removeEventListener("focus", read);
            window.removeEventListener("canvas:site-settings-changed", read);
        };
    }, [pathname]);
    const siteName = settings?.siteName?.trim() || "无限画布";
    useEffect(() => { if (CANVAS_CLOUD_ENABLED) document.title = siteName; }, [siteName]);
    const logo = settings?.logoUrl;
    const brand = settings && <Link to="/" className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-base font-medium tracking-tight">
        {logo && (/^https?:\/\//i.test(logo) || /^\/api\/library\/media\/[\w-]+$/.test(logo)) ? <img src={logo} alt="" className="size-5 object-contain" /> : <span className="size-5 bg-current" style={{ mask: "url(/logo.svg) center / contain no-repeat" }} />}{siteName}
    </Link>;
    const options: SiteOptions = {
        brand, notice: settings?.announcement,
        hidePrivateChannels: settings?.hidePrivateChannels && !session?.admin,
        syncDisabled: settings?.userCloudStorageEnabled === false,
    };
    const content = <><AnalyticsTracker /><Outlet context={options} /></>;
    return <NavigationContext.Provider value={siteNavigationTools(settings?.publicLibraryNavigationVisible === true)}>
        {CANVAS_CLOUD_ENABLED && adminRoute ? content : <UserLayout brand={brand} notice={options.notice} hidePrivateChannels={options.hidePrivateChannels}>{content}</UserLayout>}
    </NavigationContext.Provider>;
}

function AdminRoute() {
    const { brand, notice, hidePrivateChannels } = useOutletContext<SiteOptions>();
    return <CloudAdminFeature brand={brand} notice={notice} hidePrivateChannels={hidePrivateChannels} />;
}

function AccountRoute() {
    const { hidePrivateChannels } = useOutletContext<SiteOptions>();
    return <AccountPage hidePrivateChannels={hidePrivateChannels} dataManagementLink={<Link className="text-sm underline" to="/account/data">数据管理</Link>} />;
}

function DataRoute() {
    const { syncDisabled } = useOutletContext<SiteOptions>();
    return <AccountDataPage syncDisabled={syncDisabled} />;
}

export const router = createBrowserRouter([
    {
        element: <WebLayout />,
        children: [
            { path: "/extensions/:pageId", element: <PluginPageView /> },
            { path: "/", element: <HomePage /> },
            { path: "/create/history", element: <CreateHistoryPage /> },
            { path: "/create", element: <CreatePage /> },
            { path: "/assets", element: <AssetsPage /> },
            { path: "/prompts", element: <PromptsPage /> },
            { path: "/canvas", element: <CanvasPage /> },
            { path: "/canvas/:id", element: <CanvasProjectPage /> },
            ...(CANVAS_CLOUD_ENABLED ? [
                { path: "/account", element: <AccountRoute /> },
                { path: "/account/data", element: <DataRoute /> },
                { path: "/admin/*", element: <AdminRoute /> },
                { path: "/library/*", element: <div className="h-full overflow-auto"><CloudPublicFeature /></div> },
            ] : []),
            { path: "*", element: <NotFound /> },
        ],
    },
]);
