import "@infinite-canvas/workbench/startup/polyfills";
import { startLocal } from "@infinite-canvas/workbench/startup/local";

async function start() {
    const cloud = window.canvasDesktop ? await import("@infinite-canvas/workbench/startup/cloud") : undefined;
    const channelImport = cloud?.takeChannelImportFromUrl();
    await startLocal(!cloud);
    if (cloud) {
        const { accountCloudAdapter, bootstrapAccount, initializeAccountSession } = await import("@infinite-canvas/workbench/llmroam");
        const [{ connectCloudLibrary }, { router }] = await Promise.all([
            import("@infinite-canvas/workbench/services/cloud-library-actions"), import("./router"),
        ]);
        const lifetime = new AbortController();
        cloud.startCloudSettings(accountCloudAdapter, lifetime.signal);
        if (channelImport) void initializeAccountSession().then(() => cloud.consumeChannelImport(channelImport, lifetime.signal));
        let library: AbortController | undefined;
        let key: string | undefined;
        function connect() {
            const session = accountCloudAdapter.getSession();
            if (key === session.key) return;
            key = session.key;
            library?.abort();
            library = new AbortController();
            connectCloudLibrary({ mode: "desktop", ...accountCloudAdapter }, path => { void router.navigate(path); }, library.signal);
        }
        connect();
        accountCloudAdapter.subscribe(() => {
            connect();
            window.dispatchEvent(new Event("canvas:site-settings-changed"));
        });
        void bootstrapAccount().catch(() => console.error("账号连接失败，请重试"));
        for (const event of ["focus", "online"]) window.addEventListener(event, () => void initializeAccountSession());
    }
    await import("./bootstrap");
}

void start().catch((error) => {
    console.error("[workbench] startup failed", error);
    const root = document.getElementById("root")!;
    root.textContent = "暂时无法打开工作台。请确认本地程序仍在运行，并从启动命令显示的地址重新打开。";
    const button = document.createElement("button");
    button.textContent = "重试";
    button.onclick = () => location.reload();
    root.append(button);
});
