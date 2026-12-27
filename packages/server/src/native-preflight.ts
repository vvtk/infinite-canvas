import type { PluginAdapter } from "@infinite-canvas/shared/plugins";
import { installStep, type InstallReporter } from "@infinite-canvas/shared/install-progress";
import { prepare as prepareCad } from "./autocad/install.js";
import { prepare as prepareSketchup } from "./sketchup/install.js";
import { defaults, ensureDesktopDefaultPlugins } from "./plugins/desktop-defaults.js";
import { installed, installReporter, pendingInstall, publishInstalls, runtimeFailed } from "./plugins/progress.js";
import { logger } from "./utils/logger.js";

type Mode = "cad" | "sketchup";
type NativePreparer = (signal: AbortSignal, report: InstallReporter) => Promise<unknown>;

export async function prepareDesktopNativeBridges(signal: AbortSignal, prepare: Record<Mode, NativePreparer>, reporters: Record<Mode, InstallReporter>) {
    let ready = true;
    for (const mode of ["cad", "sketchup"] as const) {
        if (signal.aborted) return false;
        const report = reporters[mode];
        report(installStep("checking", "正在检查运行时", 0, 9));
        try {
            await prepare[mode](signal, report);
            report(installed);
        } catch (error) {
            ready = false;
            logger.warn("桌面原生 MCP 预装失败", { mode, error });
            report(runtimeFailed);
        }
    }
    return ready;
}

export async function prepareDesktopComponents(manager: Pick<PluginAdapter, "list" | "install">, stateFile: string, signal: AbortSignal) {
    const nodes = defaults.map(plugin => pendingInstall(plugin.id, "plugin", plugin.title));
    const cad = pendingInstall("autocad", "runtime", "AutoCAD MCP");
    const sketchup = pendingInstall("sketchup", "runtime", "SketchUp MCP");
    publishInstalls([...nodes, cad, sketchup], true);
    await ensureDesktopDefaultPlugins(manager, stateFile, signal, Object.fromEntries(nodes.map(task => [task.pluginId, task.id])));
    await prepareDesktopNativeBridges(signal, { cad: prepareCad, sketchup: prepareSketchup }, {
        cad: installReporter(cad.id)!, sketchup: installReporter(sketchup.id)!,
    });
}
