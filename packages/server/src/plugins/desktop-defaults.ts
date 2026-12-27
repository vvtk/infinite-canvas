import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { installReporter } from "./progress.js";
import { installStep } from "@infinite-canvas/shared/install-progress";
import { pluginErrorMessages, PluginError, type PluginAdapter } from "@infinite-canvas/shared/plugins";
import { VERSION } from "../config.js";

export const defaults = [
    { id: "autocad", title: "AutoCAD 节点插件", name: "canvas-plugin-autocad" },
    { id: "sketchup", title: "SketchUp 原生建模节点", name: "canvas-plugin-sketchup" },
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
export async function ensureDesktopDefaultPlugins(manager: Pick<PluginAdapter, "list" | "install">, stateFile: string,
    signal?: AbortSignal, taskIds?: Record<string, string>) {
    let ready = true;
    const prepared = await readState(stateFile);
    for (const plugin of defaults) {
        if (signal?.aborted) return false;
        const id = taskIds?.[plugin.id];
        const report = installReporter(id);
        report?.(installStep("checking", "正在检查插件", 0, 5));
        try {
            const current = (await manager.list()).find(record => record.package.name === plugin.name || record.package.infiniteCanvas.id === plugin.id);
            const record = current ?? await manager.install({ name: plugin.name, version: "latest", host: VERSION }, signal, id);
            prepared.add(plugin.id);
            await writeState(stateFile, prepared).catch(error => console.error("[plugins] 桌面默认插件状态保存失败", error));
            report?.(record.enabled ? installStep("loading", "正在加载插件", 4, 5) : { status: "completed", stage: "已安装（已停用）", progress: 100 });
        } catch (error) {
            ready = false;
            report?.({ status: "failed", stage: "安装失败", error: error instanceof PluginError ? pluginErrorMessages[error.code] : pluginErrorMessages.PLUGIN_INSTALL_FAILED });
            console.error(`[plugins] 桌面默认插件 ${plugin.name} 自动安装失败`, error);
        }
    }
    return ready;
}
