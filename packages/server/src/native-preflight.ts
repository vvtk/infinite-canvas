import type { PluginAdapter } from "@infinite-canvas/shared/plugins";
import { installStep, type InstallReporter } from "@infinite-canvas/shared/install-progress";
import { prepare as prepareCad } from "./autocad/install.js";
import { prepare as prepareSketchup } from "./sketchup/install.js";
import { defaults, ensureDesktopDefaultPlugins } from "./plugins/desktop-defaults.js";
import { finishPreflight, installed, installReporter, pendingInstall, publishInstalls, runtimeFailed } from "./plugins/progress.js";
import type { nativeMcpStatus } from "./python-bridge.js";
import { logger } from "./utils/logger.js";

type Mode = "cad" | "sketchup";
type NativePreparer = (signal: AbortSignal, report: InstallReporter) => Promise<unknown>;

export async function prepareDesktopNativeBridges(signal: AbortSignal, prepare: Partial<Record<Mode, NativePreparer>>, reporters: Record<Mode, InstallReporter>) {
    let ready = true;
    for (const mode of ["cad", "sketchup"] as const) {
        if (signal.aborted) return false;
        const run = prepare[mode];
        if (!run) continue;
        const report = reporters[mode];
        report(installStep("checking", "正在检查运行时", 0, 9));
        try {
            await run(signal, report);
            report(installed);
        } catch (error) {
            ready = false;
            logger.warn("桌面原生 MCP 预装失败", { mode, error });
            report(runtimeFailed(error, signal.aborted));
        }
    }
    return ready;
}

export async function prepareDesktopComponents(manager: Pick<PluginAdapter, "list" | "install">, stateFile: string,
    signal: AbortSignal, mcp?: Record<Mode, ReturnType<typeof nativeMcpStatus>>) {
    const nodes = defaults.map(plugin => pendingInstall(plugin.id, "plugin", plugin.title));
    const cad = pendingInstall("autocad", "runtime", "AutoCAD MCP");
    const sketchup = pendingInstall("sketchup", "runtime", "SketchUp MCP");
    const tasks = [...nodes, cad, sketchup];
    publishInstalls(tasks, true);
    try {
        const prepare: Partial<Record<Mode, NativePreparer>> = { cad: prepareCad, sketchup: prepareSketchup };
        function reporter(mode: Mode, id: string): InstallReporter {
            const send = installReporter(id)!;
            return step => {
                if (step.status === "completed") mcp?.[mode].set("stopped");
                send(step);
            };
        }
        const reporters = { cad: reporter("cad", cad.id), sketchup: reporter("sketchup", sketchup.id) };
        // 复用服务挂载时发起的本地检查；只对缺失项串行下载。
        for (const mode of ["cad", "sketchup"] as const) {
            if (await mcp?.[mode].initial) {
                reporters[mode](installed);
                delete prepare[mode];
            }
        }
        await ensureDesktopDefaultPlugins(manager, stateFile, signal, Object.fromEntries(nodes.map(task => [task.pluginId, task.id])));
        await prepareDesktopNativeBridges(signal, prepare, reporters);
    } finally {
        finishPreflight(tasks, signal.aborted);
    }
}
