import React from "react";
import { createRoot } from "react-dom/client";
import "@infinite-canvas/workbench/styles/app.css";
import { RouterProvider } from "react-router-dom";

import { StatusActionContext } from "@infinite-canvas/workbench/components/layout/user-status-actions";
import { AccountActions } from "@infinite-canvas/workbench/llmroam/ui";
import { CANVAS_CLOUD_ENABLED } from "./constant/runtime-config";
import { AppProviders } from "@infinite-canvas/workbench/components/layout/app-providers";

import { initAnalytics } from "@/lib/analytics";
import { router } from "./router";

import { NavigationContext } from "@infinite-canvas/workbench/constant/navigation-tools";
import { navigationTools } from "./navigation";

initAnalytics();
document.body.style.fontFamily = '"SF Pro Display","SF Pro Text","PingFang SC","Microsoft YaHei","Helvetica Neue",sans-serif';

createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
        <NavigationContext.Provider value={navigationTools}>
            <AppProviders>
                <StatusActionContext.Provider value={CANVAS_CLOUD_ENABLED ? AccountActions : null}>
                    <RouterProvider router={router} />
                </StatusActionContext.Provider>
            </AppProviders>
        </NavigationContext.Provider>
    </React.StrictMode>,
);
