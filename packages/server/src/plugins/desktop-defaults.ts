import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PluginAdapter } from "@infinite-canvas/shared/plugins";
import { VERSION } from "../config.js";

const defaults = [
    { id: "autocad", name: "canvas-plugin-autocad" },
    { id: "sketchup", name: "canvas-plugin-sketchup" },
] as const;

type DesktopPluginState = { installed: string[] };

async function readState(file: string) {
    try {
        const value = JSON.parse(await readFile(file, "utf8")) as DesktopPluginState;
        return new Set(Array.isArray(value.installed) ? value.installed : []);
    } catch {
        return new Set<string>();
    }
}

async function writeState(file: string, installed: Set<string>) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, JSON.stringify({ installed: [...installed] }), { mode: 0o600 });
}

/** 桌面端官方插件准备；失败只影响本次准备，不阻塞工作台启动。 */
export async function ensureDesktopDefaultPlugins(manager: Pick<PluginAdapter, "list" | "install">, stateFile: string) {
    let ready = true;
    try {
        const installed = await manager.list();
        const prepared = await readState(stateFile);
        const markPrepared = async (id: string) => {
            prepared.add(id);
            await writeState(stateFile, prepared).catch((error) => console.error("[plugins] 桌面默认插件状态保存失败", error));
        };

        for (const plugin of defaults) {
            if (installed.some((record) => record.package.name === plugin.name || record.package.infiniteCanvas.id === plugin.id)) {
                await markPrepared(plugin.id);
                continue;
            }
            try {
                await manager.install({ name: plugin.name, version: "latest", host: VERSION });
                await markPrepared(plugin.id);
            } catch (error) {
                ready = false;
                console.error(`[plugins] 桌面默认插件 ${plugin.name} 自动安装失败`, error);
            }
        }
    } catch (error) {
        ready = false;
        console.error("[plugins] 桌面默认插件初始化失败", error);
    }
    return ready;
}
