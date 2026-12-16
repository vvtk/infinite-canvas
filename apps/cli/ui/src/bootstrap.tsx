import React from "react";
import { createRoot } from "react-dom/client";
import "@infinite-canvas/workbench/styles/app.css";
import { RouterProvider } from "react-router-dom";

import { StatusActionContext } from "@infinite-canvas/workbench/components/layout/user-status-actions";
import { AccountActions } from "@infinite-canvas/workbench/llmroam/ui";
import { AppProviders } from "@infinite-canvas/workbench/components/layout/app-providers";

import { router } from "./router";

import { NavigationContext } from "@infinite-canvas/workbench/constant/navigation-tools";
import { navigationTools } from "./navigation";

document.body.style.fontFamily = '"SF Pro Display","SF Pro Text","PingFang SC","Microsoft YaHei","Helvetica Neue",sans-serif';

createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
        <NavigationContext.Provider value={navigationTools}>
            <AppProviders>
                <StatusActionContext.Provider value={window.canvasDesktop ? AccountActions : null}>
                    <RouterProvider router={router} />
                </StatusActionContext.Provider>
            </AppProviders>
        </NavigationContext.Provider>
    </React.StrictMode>,
);
