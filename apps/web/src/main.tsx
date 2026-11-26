import { startBrowser } from "@infinite-canvas/workbench/startup/browser";

import { CANVAS_CLOUD_ENABLED } from "./constant/runtime-config";

async function start() {
    await startBrowser();
    if (CANVAS_CLOUD_ENABLED) {
        const { bootstrapAccount } = await import("@infinite-canvas/workbench/llmroam");
        await bootstrapAccount();
    }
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
