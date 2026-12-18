import { app, dialog, Menu, shell, Tray } from "electron";
import { join } from "node:path";

export function showWorkbench(window, activate = true) {
    // Windows 下仅调用 focus() 时，Electron 可能已聚焦，但浏览器仍是系统前台窗口。
    if (activate && process.platform === "win32" && window.isVisible() && !window.isFocused() && !window.isMinimized()) {
        window.minimize();
    }
    if (window.isMinimized()) window.restore();
    window.show();
    window.moveTop();
    window.focus();
}

export function createWorkbenchTray(window, local) {
    let tray;
    const contents = window.webContents;
    const show = () => showWorkbench(window);
    const item = (label, path) => ({ label, click() {
        show();
        if (local(contents.getURL())) contents.send("canvas:tray-navigate", path);
    } });
    let recent = [];
    let updateItem;
    function update() {
        if (!tray) return;
        const more = recent.slice(3);
        tray.setContextMenu(Menu.buildFromTemplate([
            { label: recent.length ? "最近使用" : "暂无最近记录", enabled: false },
            ...recent.slice(0, 3),
            { label: "更多", submenu: [
                ...more, ...(more.length ? [{ type: "separator" }] : []),
                item("全部对话", "/create/history"), item("画布库", "/canvas"), item("我的项目", "/projects"),
            ] },
            { type: "separator" },
            ...(updateItem ? [updateItem, { type: "separator" }] : []),
            item("新建对话", "/create"),
            item("新建画布", "/canvas?mode=new"),
            { label: "意见反馈", click: () => {
                void shell.openExternal("https://github.com/vvtk/infinite-canvas#联系方式").catch(() => dialog.showErrorBox("无法打开链接", "请在项目主页查看联系方式。"));
            } },
            { type: "separator" },
            window.isVisible() && !window.isMinimized() ? { label: "隐藏到托盘", click: () => window.hide() } : { label: "显示工作台", click: show },
            { label: "退出", click: () => {
                if (!window.isVisible() || window.isMinimized()) show();
                window.close();
            } },
        ]));
    }
    window.once("show", () => {
        tray = new Tray(join(app.getAppPath(), "tray.png"));
        tray.setToolTip("无限画布 · 本地工作台");
        tray.on("click", show);
    });
    contents.ipc.on("canvas:tray-recent", (event, entries) => {
        if (event.senderFrame !== contents.mainFrame || !local(contents.getURL()) || !Array.isArray(entries)) return;
        recent = entries.slice(0, 8).flatMap(entry => {
            if (typeof entry?.label !== "string" || typeof entry.id !== "string" || !["canvas", "session"].includes(entry.kind)) return [];
            const id = encodeURIComponent(entry.id.toWellFormed());
            return item(entry.label.replace(/[\x00-\x1f]/g, " ").replaceAll("&", "&&"), entry.kind === "canvas" ? "/canvas/" + id : "/create?session=" + id);
        });
        update();
    });
    for (const event of ["show", "hide", "minimize", "restore"]) window.on(event, update);
    window.once("closed", () => tray?.destroy());
    return (label, open) => {
        if (label === updateItem?.label) return;
        updateItem = label ? { label, click() { show(); open(); } } : undefined;
        update();
    };
}
