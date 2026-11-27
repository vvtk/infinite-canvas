import { PluginPageView } from "@infinite-canvas/workbench/components/plugins/plugin-contributions";
import { useEffect, useState } from "react";
import { createBrowserRouter, Link, Outlet, useLocation, useOutletContext } from "react-router-dom";

import { AnalyticsTracker } from "@/components/layout/analytics-tracker";
import UserLayout from "@infinite-canvas/workbench/layouts/user-layout";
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

type SiteOptions = { hidePrivateChannels?: boolean; syncDisabled?: boolean };

function WebLayout() {
    const { pathname } = useLocation();
    const session = useCloudSession();
    const [settings, setSettings] = useState<PublicSettings>();
    useEffect(() => {
        if (!CANVAS_CLOUD_ENABLED) return;
        const controller = new AbortController();
        const read = () => void accountCloudAdapter.request<PublicSettings>("/library/settings", undefined, "GET", controller.signal).then((next) => {
            if (!controller.signal.aborted) setSettings(next);
        }).catch(() => {});
        read();
        window.addEventListener("focus", read);
        return () => { controller.abort(); window.removeEventListener("focus", read); };
    }, [pathname]);
    const siteName = settings?.siteName?.trim() || "无限画布";
    useEffect(() => { if (CANVAS_CLOUD_ENABLED) document.title = siteName; }, [siteName]);
    const options: SiteOptions = { hidePrivateChannels: settings?.hidePrivateChannels && !session?.admin, syncDisabled: settings?.userCloudStorageEnabled === false };
    const logo = settings?.logoUrl;
    const brand = settings && <Link to="/" className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-base font-medium tracking-tight">
        {logo && (/^https?:\/\//i.test(logo) || /^\/api\/library\/media\/[\w-]+$/.test(logo)) ? <img src={logo} alt="" className="size-5 object-contain" /> : <span className="size-5 bg-current" style={{ mask: "url(/logo.svg) center / contain no-repeat" }} />}{siteName}
    </Link>;
    return <NavigationContext.Provider value={siteNavigationTools(settings?.publicLibraryNavigationVisible === true)}><UserLayout brand={brand} notice={settings?.announcement} hidePrivateChannels={options.hidePrivateChannels}>
        <AnalyticsTracker />
        <Outlet context={options} />
    </UserLayout></NavigationContext.Provider>;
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
                { path: "/admin/*", element: <div className="h-full overflow-auto"><CloudAdminFeature /></div> },
                { path: "/library/*", element: <div className="h-full overflow-auto"><CloudPublicFeature /></div> },
            ] : []),
            { path: "*", element: <NotFound /> },
        ],
    },
]);
