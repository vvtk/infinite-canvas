import { startBrowser } from "@infinite-canvas/workbench/startup/browser";

import { CANVAS_CLOUD_ENABLED } from "./constant/runtime-config";

async function start() {
    if (!CANVAS_CLOUD_ENABLED) {
        await startBrowser();
        await import("./bootstrap");
        return;
    }

    const { accountCloudAdapter, bootstrapAccount, initializeAccountSession } = await import("@infinite-canvas/workbench/llmroam");
    const { selectBrowserDataNamespace } = await import("@infinite-canvas/workbench/services/cloud-data");
    await initializeAccountSession();
    const session = accountCloudAdapter.getSession();
    selectBrowserDataNamespace(session);

    let switching = false;
    let disposeCloud: (() => Promise<void>) | undefined;
    accountCloudAdapter.subscribe(() => {
        if (switching || session.key === accountCloudAdapter.getSession().key) return;
        switching = true;
        document.getElementById("root")!.hidden = true;
        void Promise.resolve(disposeCloud?.()).finally(() => location.reload());
    });
    await startBrowser();
    if (switching) return;
    await bootstrapAccount();
    if (switching) return;
    const { configureCloudData } = await import("./cloud-data");
    disposeCloud = configureCloudData(accountCloudAdapter, session);
    window.addEventListener("focus", () => { if (!switching) void initializeAccountSession(); });
    await import("./bootstrap");
}

void start().catch((error) => {
    console.error("[web] startup failed", error);
    const root = document.getElementById("root")!;
    root.textContent = "暂时无法打开画布。请确认浏览器允许保存网站数据，然后重试。";
    const button = document.createElement("button");
    button.textContent = "重试";
    button.onclick = () => location.reload();
    root.append(button);
});
