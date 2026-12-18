import type { Server } from "node:http";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { WebHost } from "@infinite-canvas/server";

export async function createDevWeb(http: Server): Promise<WebHost> {
    const { createServer } = await import("vite");
    const vite = await createServer({
        configFile: fileURLToPath(new URL("../ui/vite.config.ts", import.meta.url)),
        server: { middlewareMode: true, hmr: { server: http } },
        appType: "spa",
    });
    const desktop = process.env.INFINITE_CANVAS_DESKTOP_DEV;
    if (desktop && process.env.INFINITE_CANVAS_DESKTOP_HOST === "1" && process.send) {
        const preload = join(desktop, "preload.cjs");
        const entries = ["main.mjs", "cloud.mjs", "workbench.mjs"].map(name => join(desktop, name));
        const splash = join(desktop, "splash") + sep;
        const sources = ["update", "splash", "../cli/src", "../../packages/server/src", "../../packages/shared/src", "../../packages/model-runtime/src"]
            .map(dir => resolve(desktop, dir) + sep);
        vite.watcher.add([preload, ...entries, ...sources]);
        vite.watcher.on("change", file => {
            const path = resolve(file);
            if (path === preload) return vite.ws.send({ type: "full-reload" });
            if (!entries.includes(path) && !sources.some(dir => path.startsWith(dir))) return;
            if ((!path.startsWith(splash) && !/\.[cm]?[jt]s$/.test(path)) || path.endsWith(".test.ts") || !process.connected) return;
            console.log("桌面开发服务正在重启：", file);
            process.send?.({ type: "restart-desktop" });
        });
    }
    return { middleware: vite.middlewares, close: () => vite.close() };
}
