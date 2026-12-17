import { startup } from "vite-plugin-electron";

// 工作台的 Vite 由 CLI 托管；只在窗口确认关闭、服务释放工作区后替换 Electron。
async function launch() {
    const started = await startup([".", ...process.argv.slice(2)], {
        env: { ...process.env, INFINITE_CANVAS_DESKTOP_DEV: import.meta.dirname },
    });
    if (!started) return;
    process.electronApp.on("message", message => {
        if (message === "restart-desktop") void launch();
    });
}

await launch();
