const { contextBridge, ipcRenderer } = require("electron");
if (process.isMainFrame) contextBridge.exposeInMainWorld("canvasDesktop", {
    login: () => ipcRenderer.invoke("canvas:login"),
    titleBar: (action, value) => ipcRenderer.send("canvas:titlebar", action, value),
});
