import { ensurePluginsLoaded } from "../lib/plugins/manager";
import { useCanvasStore } from "../stores/canvas/use-canvas-store";
import { loadProjects } from "../stores/use-creative-project-store";

// 复用主页正在进行的读取；可恢复的错误由 StorageNotice 和侧栏提供重试。
export function reportDesktopReady() {
    const desktop = window.canvasDesktop;
    if (!desktop) return;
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
    return () => { active = false; cancelAnimationFrame(frame); };
}
