import "@infinite-canvas/workbench/startup/polyfills";
import { selectBrowserDataNamespace, startBrowser } from "@infinite-canvas/workbench/startup/browser";

import { consumeChannelImport, startCloudSettings, takeChannelImportFromUrl } from "@infinite-canvas/workbench/startup/cloud";
import { CANVAS_CLOUD_ENABLED } from "./constant/runtime-config";

async function start() {
    if (!CANVAS_CLOUD_ENABLED) {
        await startBrowser();
        await import("./bootstrap");
        return;
    }

    const channelImport = takeChannelImportFromUrl();
    const { getSession, initializeAccountSession, subscribe } = await import("@infinite-canvas/workbench/llmroam/session");
    await initializeAccountSession();
    const session = getSession();
    selectBrowserDataNamespace(session);

    const lifetime = new AbortController();
    let switching = false;
    let disposeCloud: (() => Promise<void>) | undefined;
    subscribe(() => {
        if (switching || session.key === getSession().key) return;
        switching = true;
        lifetime.abort();
        document.getElementById("root")!.hidden = true;
        void Promise.resolve(disposeCloud?.()).finally(() => location.reload());
    });
    await startBrowser(false);
    if (switching) return;
    const { accountCloudAdapter, bootstrapAccount } = await import("@infinite-canvas/workbench/llmroam");
    if (switching) return;
    startCloudSettings(accountCloudAdapter, lifetime.signal);
    await bootstrapAccount();
    if (switching) return;
    consumeChannelImport(channelImport, lifetime.signal);
    const [{ configureCloudData }, { initializeCloudWeb }, { cloudLibraryActions }, { router }] = await Promise.all([
        import("./cloud-data"), import("@infinite-canvas/workbench/pages/cloud"),
        import("@infinite-canvas/workbench/services/cloud-library-actions"), import("./router"),
    ]);
    if (switching) return;
    const stopLibrary = initializeCloudWeb({
        mode: "cloud-web",
        ...accountCloudAdapter,
        ...cloudLibraryActions((path) => { void router.navigate(path); }, lifetime.signal, Boolean(session.userId)),
    });
    lifetime.signal.addEventListener("abort", stopLibrary, { once: true });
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
