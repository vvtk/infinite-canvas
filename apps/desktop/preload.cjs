const { contextBridge, ipcRenderer } = require("electron");
if (process.isMainFrame) contextBridge.exposeInMainWorld("canvasDesktop", {
    selectFolder: () => ipcRenderer.invoke("canvas:select-folder"),
    tray: process.platform === "win32" ? {
        recent: entries => ipcRenderer.send("canvas:tray-recent", entries),
        onNavigate(callback) {
            const listener = (_, path) => callback(path);
            ipcRenderer.on("canvas:tray-navigate", listener);
            return () => { ipcRenderer.off("canvas:tray-navigate", listener); };
        },
    } : undefined,
    update: action => ipcRenderer.send("canvas:update", action),
    onUpdate(callback) {
        const listener = (_, state) => callback(state);
        ipcRenderer.on("canvas:update-state", listener);
        ipcRenderer.send("canvas:update", "subscribe");
        return () => { ipcRenderer.off("canvas:update-state", listener); };
    },
    login: () => ipcRenderer.invoke("canvas:login"),
    titleBar: (action, value) => ipcRenderer.send("canvas:titlebar", action, value),
});
