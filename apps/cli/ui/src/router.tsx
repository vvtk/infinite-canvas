import { bindAgentNavigation } from "@infinite-canvas/workbench/stores/use-agent-runs";
import { PluginPageView } from "@infinite-canvas/workbench/components/plugins/plugin-contributions";
import { lazy, Suspense, useEffect } from "react";
import { reportDesktopReady } from "@infinite-canvas/workbench/startup/desktop";
import { LibraryBig } from "lucide-react";
import { NavigationContext } from "@infinite-canvas/workbench/constant/navigation-tools";
import { navigationTools } from "./navigation";
import { useSiteLayout } from "@infinite-canvas/workbench/components/layout/use-site-layout";
import { createBrowserRouter, Outlet } from "react-router-dom";

import UserLayout from "@infinite-canvas/workbench/layouts/user-layout";
import ProjectsPage from "@infinite-canvas/workbench/pages/projects";
import AssetsPage from "@infinite-canvas/workbench/pages/assets";
import CanvasPage from "@infinite-canvas/workbench/pages/canvas";
import CanvasProjectPage, { CanvasRuntimes } from "@infinite-canvas/workbench/pages/canvas/project";
import CreatePage from "@infinite-canvas/workbench/pages/create";
import CreateHistoryPage from "@infinite-canvas/workbench/pages/create/history";
import HomePage from "@infinite-canvas/workbench/pages/home";
import NotFound from "@infinite-canvas/workbench/pages/not-found";
import PromptsPage from "@infinite-canvas/workbench/pages/prompts";

const AccountData = lazy(async () => ({ default: (await import("@infinite-canvas/workbench/components/account-data")).AccountDataPage }));
const PublicLibrary = lazy(async () => ({ default: (await import("@infinite-canvas/workbench/pages/cloud")).CloudPublicFeature }));

function LocalLayout() {
    useEffect(reportDesktopReady, []);
    const { settings, options } = useSiteLayout();
    const tools = settings?.publicLibraryNavigationVisible ? [...navigationTools, { slug: "library", label: "公共库", icon: LibraryBig }] : navigationTools;
    return <NavigationContext.Provider value={tools}>
        <CanvasRuntimes />
        <UserLayout {...options}><Outlet /></UserLayout>
    </NavigationContext.Provider>;
}

export const router = createBrowserRouter([
    {
        element: <LocalLayout />,
        children: [
            { path: "/extensions/:pageId", element: <PluginPageView /> },
            { path: "/", element: <HomePage /> },
            { path: "/create/history", element: <CreateHistoryPage /> },
            { path: "/create", element: <CreatePage /> },
            { path: "/projects/:id?", element: <ProjectsPage /> },
            { path: "/assets", element: <AssetsPage /> },
            { path: "/prompts", element: <PromptsPage /> },
            { path: "/canvas", element: <CanvasPage /> },
            { path: "/canvas/:id", element: <CanvasProjectPage /> },
            ...(window.canvasDesktop ? [
                { path: "/account/data", element: <Suspense><AccountData /></Suspense> },
                { path: "/library/*", element: <div className="h-full overflow-auto"><Suspense fallback={<p role="status">正在打开公共库…</p>}><PublicLibrary /></Suspense></div> },
            ] : []),
            { path: "*", element: <NotFound /> },
        ],
    },
]);

bindAgentNavigation(url => { void router.navigate(url); });
