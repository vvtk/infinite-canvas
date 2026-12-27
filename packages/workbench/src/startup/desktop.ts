import { useInstallStore } from "../stores/use-install-store";
import { usePluginStore } from "../stores/use-plugin-store";
import { ensurePluginsLoaded, refreshPlugins, waitForPlugin } from "../lib/plugins/manager";
import { useCanvasStore } from "../stores/canvas/use-canvas-store";
import { loadProjects } from "../stores/use-creative-project-store";

async function loadInstalledPlugin(pluginId: string) {
    await ensurePluginsLoaded();
    await refreshPlugins();
    await waitForPlugin(pluginId);
    const { plugins, states } = usePluginStore.getState();
    const record = plugins.find(item => item.package.infiniteCanvas.id === pluginId);
    return !!record && (!record.enabled || states[pluginId]?.status === "active");
}

function subscribeInstalls(desktop: NonNullable<Window["canvasDesktop"]>) {
    const loading = new Set<string>();
    const unsubscribe = desktop.onInstallProgress(event => {
        const store = useInstallStore.getState();
        if ("step" in event) {
            // HTTP 回执可能先于最后一条服务端进度到达，不覆盖已经进入加载阶段的任务。
            if (store.tasks.find(t => t.id === event.id)?.status !== "loading") store.step(event.id, event.step);
            return;
        }
        store.receive(event.tasks);
        for (const task of event.tasks) {
            if (task.kind !== "plugin" || !task.pluginId || task.status !== "loading" || loading.has(task.id)) continue;
            loading.add(task.id);
            void loadInstalledPlugin(task.pluginId).catch(() => false).then(success => {
                desktop.finishPluginLoad(task.id, success);
                loading.delete(task.id);
            });
        }
    });
    const stop = useInstallStore.subscribe(({ tasks }, previous) => {
        const removed = previous.tasks.filter(old => old.hostInitiated && !tasks.some(t => t.id === old.id));
        if (removed.length) desktop.forgetInstalls(removed.map(t => t.id));
    });
    return () => { unsubscribe(); stop(); };
}

// 复用主页正在进行的读取；可恢复的错误由 StorageNotice 和侧栏提供重试。
export function reportDesktopReady() {
    const desktop = window.canvasDesktop;
    if (!desktop) return;
    const unsubscribe = subscribeInstalls(desktop);
    let active = true;
    let frame = 0;
    const canvas = useCanvasStore.getState();
    const plugins = ensurePluginsLoaded().catch(() => {});
    void Promise.allSettled([loadProjects(), canvas.hydrated || canvas.loadError ? undefined : canvas.load()]).then(async () => {
        if (!active) return;
        desktop.startup("plugins");
        await plugins;
        if (!active) return;
        desktop.startup("rendering");
        frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() => desktop.startup("ready"));
        });
    });
    return () => { active = false; unsubscribe(); cancelAnimationFrame(frame); };
}
