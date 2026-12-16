import React from "react";
import { createRoot } from "react-dom/client";
import "@infinite-canvas/workbench/styles/app.css";
import { RouterProvider } from "react-router-dom";

import { StatusActionContext } from "@infinite-canvas/workbench/components/layout/user-status-actions";
import { AccountActions } from "@infinite-canvas/workbench/llmroam/ui";
import { AppProviders } from "@infinite-canvas/workbench/components/layout/app-providers";

import { router } from "./router";


document.body.style.fontFamily = '"SF Pro Display","SF Pro Text","PingFang SC","Microsoft YaHei","Helvetica Neue",sans-serif';

createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
        <AppProviders>
            <StatusActionContext.Provider value={window.canvasDesktop ? AccountActions : null}>
                <RouterProvider router={router} />
            </StatusActionContext.Provider>
        </AppProviders>
    </React.StrictMode>,
);
