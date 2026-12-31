const { contextBridge, ipcRenderer } = require("electron");
if (process.isMainFrame) window.addEventListener("error", event => {
    if (event.target instanceof HTMLScriptElement && event.target.type === "module") ipcRenderer.send("canvas:startup", "failed");
}, true);
if (process.isMainFrame) contextBridge.exposeInMainWorld("canvasDesktop", {
    platform: process.platform, arch: process.arch,
    startup: phase => ipcRenderer.send("canvas:startup", phase),
    autocad: (process.platform === "win32" && process.arch === "x64") || (process.platform === "darwin" && ["x64", "arm64"].includes(process.arch)),
    sketchup: (process.platform === "win32" && process.arch === "x64") || (process.platform === "darwin" && ["x64", "arm64"].includes(process.arch)),
    selectFolder: () => ipcRenderer.invoke("canvas:select-folder"),
    tray: process.platform === "win32" ? {
        recent: entries => ipcRenderer.send("canvas:tray-recent", entries),
        onFeedback(callback) {
            const listener = () => callback();
            ipcRenderer.on("canvas:tray-feedback", listener);
            return () => { ipcRenderer.off("canvas:tray-feedback", listener); };
        },
        onNavigate(callback) {
            const listener = (_, path) => callback(path);
            ipcRenderer.on("canvas:tray-navigate", listener);
            return () => { ipcRenderer.off("canvas:tray-navigate", listener); };
        },
    } : undefined,
    updating: () => process.platform === "darwin" && ipcRenderer.sendSync("canvas:updating"),
    update: action => ipcRenderer.send("canvas:update", action),
    onInstallProgress(callback) {
        const listener = (_, event) => callback(event);
        ipcRenderer.on("canvas:install-progress", listener);
        ipcRenderer.send("canvas:install", "subscribe");
        return () => { ipcRenderer.off("canvas:install-progress", listener); };
    },
    finishPluginLoad: (id, success) => ipcRenderer.send("canvas:install", "loaded", id, success),
    forgetInstalls: ids => ipcRenderer.send("canvas:install", "forget", ids),
    onNativeMcp(callback) {
        const listener = (_, state) => callback(state);
        ipcRenderer.on("canvas:native-mcp", listener);
        ipcRenderer.send("canvas:native-mcp");
        return () => { ipcRenderer.off("canvas:native-mcp", listener); };
    },
    onUpdate(callback) {
        const listener = (_, state) => callback(state);
        ipcRenderer.on("canvas:update-state", listener);
        ipcRenderer.send("canvas:update", "subscribe");
        return () => { ipcRenderer.off("canvas:update-state", listener); };
    },
    login: () => ipcRenderer.invoke("canvas:login"),
    titleBar: (action, value) => ipcRenderer.send("canvas:titlebar", action, value),
    syncTheme: theme => ipcRenderer.send("canvas:theme", theme),
});
