import React from "react";
import { createRoot } from "react-dom/client";
import "@infinite-canvas/workbench/styles/app.css";
import { RouterProvider } from "react-router-dom";

import { StatusActionContext } from "@infinite-canvas/workbench/components/layout/user-status-actions";
import { AccountActions } from "@infinite-canvas/workbench/llmroam/ui";
import { AppProviders } from "@infinite-canvas/workbench/components/layout/app-providers";

import { router } from "./router";


document.body.style.fontFamily = '"SF Pro Display","SF Pro Text","PingFang SC","Microsoft YaHei","Helvetica Neue",sans-serif';

const reportFailure = window.canvasDesktop ? (error: unknown) => {
    console.error("[workbench] render failed", error);
    window.canvasDesktop?.startup("failed");
} : undefined;

createRoot(document.getElementById("root")!, reportFailure ? { onUncaughtError: reportFailure } : undefined).render(
    <React.StrictMode>
        <AppProviders>
            <StatusActionContext.Provider value={window.canvasDesktop ? AccountActions : null}>
                <RouterProvider router={router} onError={reportFailure} />
            </StatusActionContext.Provider>
        </AppProviders>
    </React.StrictMode>,
);
