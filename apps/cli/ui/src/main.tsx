import "@infinite-canvas/workbench/startup/polyfills";
import { startLocal } from "@infinite-canvas/workbench/startup/local";

async function start() {
    await startLocal();
    if (window.canvasDesktop) {
        const { accountCloudAdapter, bootstrapAccount, initializeAccountSession } = await import("@infinite-canvas/workbench/llmroam");
        const { initializeCloudWeb } = await import("@infinite-canvas/workbench/services/cloud/runtime");
        initializeCloudWeb({ mode: "desktop", ...accountCloudAdapter });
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
