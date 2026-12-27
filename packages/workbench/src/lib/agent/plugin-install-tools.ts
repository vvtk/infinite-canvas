import { getPluginErrorMessage, PluginError, selectPluginVersion } from "@infinite-canvas/shared/plugins";
import { toolInputSchemas } from "@infinite-canvas/shared/canvas/tools/schemas";
import { APP_VERSION } from "@workbench/constant/env";
import { listNodeDefinitions } from "@workbench/lib/canvas/node-registry";
import { ensurePluginsLoaded, installPlugin, setPluginEnabled, waitForPlugin } from "@workbench/lib/plugins/manager";
import { plugins } from "@workbench/services/plugins/runtime";
import { usePluginStore } from "@workbench/stores/use-plugin-store";

export async function runPluginInstallTool(name: "canvas_list_plugins" | "canvas_install_plugin", input: unknown, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const args = toolInputSchemas[name].parse(input);
    await ensurePluginsLoaded();
    signal?.throwIfAborted();
    if (name === "canvas_list_plugins") {
        const keyword = (args as { keyword?: string }).keyword?.toLowerCase();
        const matches = (entry: { name: string; title: string; description?: string }) => !keyword ||
            [entry.name, entry.title, entry.description].some(value => value?.toLowerCase().includes(keyword));
        const { plugins: installed, states } = usePluginStore.getState();
        const records = installed.map(({ package: pkg, enabled, local, startupSkipped }) => ({
            id: pkg.infiniteCanvas.id, name: pkg.name, title: pkg.infiniteCanvas.name, description: pkg.description,
            version: pkg.version, enabled, local: Boolean(local), startupSkipped: Boolean(startupSkipped),
            status: states[pkg.infiniteCanvas.id]?.status ?? "disabled",
        })).filter(matches);
        try {
            const index = await plugins.index();
            signal?.throwIfAborted();
            return { installed: records, available: index.plugins.filter(matches).map(entry => ({
                name: entry.name, title: entry.title, description: entry.description,
                latest: selectPluginVersion(entry, "latest", APP_VERSION) ?? null,
            })) };
        } catch (error) {
            signal?.throwIfAborted();
            return { installed: records, available: [], marketError: getPluginErrorMessage(error) };
        }
    }
    const { name: packageName, version } = args as { name: string; version?: string };
    let record = usePluginStore.getState().plugins.find(item => item.package.name === packageName);
    if (!record || version && version !== record.package.version) {
        record = await installPlugin({ name: packageName, version: version ?? "latest" }, signal, { enable: true });
    }
    signal?.throwIfAborted();
    if (!record.enabled || record.startupSkipped) await setPluginEnabled(record, true);
    signal?.throwIfAborted();
    const id = record.package.infiniteCanvas.id;
    await waitForPlugin(id);
    signal?.throwIfAborted();
    if (usePluginStore.getState().states[id]?.status !== "active") throw new PluginError("PLUGIN_LOAD_FAILED");
    return {
        id, name: record.package.name, title: record.package.infiniteCanvas.name, version: record.package.version,
        enabled: true, status: "active",
        nodeTypes: listNodeDefinitions().filter(node => node.type.startsWith(`${id}:`)).map(({ type, title }) => ({ type, title })),
    };
}
