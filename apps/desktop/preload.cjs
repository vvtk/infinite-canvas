const { contextBridge, ipcRenderer } = require("electron");
if (process.isMainFrame) contextBridge.exposeInMainWorld("canvasDesktop", {
    tray: process.platform === "win32" ? {
        recent: entries => ipcRenderer.send("canvas:tray-recent", entries),
        onNavigate(callback) {
            const listener = (_, path) => callback(path);
            ipcRenderer.on("canvas:tray-navigate", listener);
            return () => { ipcRenderer.off("canvas:tray-navigate", listener); };
        },
    } : undefined,
    login: () => ipcRenderer.invoke("canvas:login"),
    titleBar: (action, value) => ipcRenderer.send("canvas:titlebar", action, value),
});
