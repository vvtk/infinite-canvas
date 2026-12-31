import { app, autoUpdater, BrowserWindow, dialog, shell } from "electron";
import { createWorkbenchTray, showWorkbench } from "./workbench.mjs";
import { createUpdates } from "./update/controller.mjs";
import { createDesktopInstalls } from "./splash/installs.mjs";
import { createSplash } from "./splash/window.mjs";
import { normalizeStartupTheme, saveStartupTheme } from "./splash/theme.mjs";
import { connectDesktopCloud } from "./cloud.mjs";
import { fork } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

let host;
let window;
let stopping = false;
let restarting = false;
let startupError;
let pendingInstall;
let installing = false;
let updates;
let startup;
let installs;
let workbenchUrl;
const nativeMcp = { cad: "stopped", sketchup: "stopped" };
function sendNativeMcp() {
    if (window && !window.isDestroyed() && window.webContents.getURL().startsWith(`${workbenchUrl}/`)) {
        window.webContents.send("canvas:native-mcp", nativeMcp);
    }
}

function loadWorkbench() {
    void window.loadURL(workbenchUrl).catch(() => startup?.("failed"));
}

async function showNativeDialog(parent, message) {
    const cad = message.type === "cad-dialog";
    let show;
    try {
        show = cad ? (await import("./autocad/dialog.mjs")).cadDialog : (await import("./sketchup/dialog.mjs")).sketchupDialog;
    } catch {
        dialog.showErrorBox(`无法加载 ${cad ? "AutoCAD" : "SketchUp"} 对话框`, "请使用完整安装包重新安装无限画布。");
        return null;
    }
    if (stopping || parent.isDestroyed()) return null;
    return show(parent, message);
}

app.on("window-all-closed", () => app.quit());
app.on("will-quit", (event) => {
    if (installing) return event.preventDefault();
    if (host) {
        event.preventDefault();
        stopping = true;
        if (host.connected) host.disconnect();
    } else if (pendingInstall) {
        // 仅在窗口确认离开、CLI 已退出并释放目录锁之后交给系统。
        event.preventDefault();
        const install = pendingInstall;
        pendingInstall = undefined;
        installing = true;
        const failed = error => {
            installing = false;
            const detail = process.platform === "darwin" ? `${error.message}\n请重新打开工作台重试，或下载恢复用 DMG。` : "请重新打开工作台，检测更新后重试。";
            dialog.showErrorBox("无法安装更新", detail);
            app.quit();
        };
        void install().then(relaunch => {
            installing = false;
            if (!relaunch) return app.quit();
            autoUpdater.once("error", failed);
            relaunch();
        }).catch(failed);
    }
});

async function openWorkbench(origin) {
    window = new BrowserWindow({
        title: "无限画布", width: 1280, height: 840, show: false,
        titleBarStyle: "hidden", titleBarOverlay: { height: 36, color: "#00000000" },
        webPreferences: { preload: join(app.getAppPath(), "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const contents = window.webContents;
    if (!app.isPackaged) window.once("show", () => contents.openDevTools({ mode: "detach", activate: false }));
    contents.on("before-input-event", (event, input) => {
        if (input.type !== "keyDown" || input.isAutoRepeat) return;
        const f12 = input.key === "F12" && !input.control && !input.shift && !input.alt && !input.meta;
        const inspect = input.key.toLowerCase() === "i" && (process.platform === "darwin"
            ? input.meta && input.alt && !input.control && !input.shift
            : input.control && input.shift && !input.alt && !input.meta);
        if (!f12 && !inspect) return;
        event.preventDefault();
        if (contents.isDevToolsOpened()) contents.closeDevTools();
        else contents.openDevTools({ mode: "detach" });
    });
    // 模型 SDK 会将浏览器标识写入请求头，应用名必须使用 ASCII。
    contents.setUserAgent(contents.getUserAgent().replace(app.name, "InfiniteCanvas"));
    const local = (url) => URL.canParse(url) && new URL(url).origin === origin;
    if (process.platform !== "darwin") window.removeMenu();
    const tray = process.platform === "win32" ? createWorkbenchTray(window, local) : undefined;
    contents.ipc.on("canvas:startup", (event, phase) => {
        if (event.senderFrame !== contents.mainFrame || !local(contents.getURL()) || typeof phase !== "string" || phase === "preflight") return;
        startup?.(phase);
    });
    contents.on("render-process-gone", () => startup?.("failed"));
    contents.on("preload-error", () => startup?.("failed"));
    contents.on("did-start-navigation", details => {
        if (details.isMainFrame && !details.isSameDocument) startup?.("workspace");
    });
    contents.ipc.handle("canvas:select-folder", async event => {
        if (startup || event.senderFrame !== contents.mainFrame || !local(contents.getURL())) return;
        const result = await dialog.showOpenDialog(window, { properties: ["openDirectory", "createDirectory"] });
        return result.filePaths[0];
    });
    contents.ipc.on("canvas:titlebar", (event, action, value) => {
        if (event.senderFrame !== contents.mainFrame || !local(contents.getURL())) return;
        if (startup && action !== "theme") return;
        if (action === "theme" && process.platform !== "darwin" && typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) {
            window.setTitleBarOverlay({ symbolColor: value });
        } else if (action === "fullscreen") {
            window.setFullScreen(!window.isFullScreen());
        } else if (action === "hide" && process.platform === "win32") {
            window.hide();
        } else if (action === "close") {
            window.close();
        } else if (action === "edit" && ["Z", "Y", "X", "C", "V", "A"].includes(value)) {
            // 让画布快捷键与原生文本编辑共用当前焦点和按键处理。
            const mac = process.platform === "darwin";
            const redo = value === "Y" && mac;
            const modifiers = redo ? ["meta", "shift"] : [mac ? "meta" : "control"];
            for (const type of ["keyDown", "keyUp"]) contents.sendInputEvent({ type, keyCode: redo ? "Z" : value, modifiers });
        }
    });
    contents.ipc.on("canvas:install", (event, action, value, success) => {
        if (event.senderFrame !== contents.mainFrame || !local(contents.getURL())) return;
        if (action === "subscribe") installs.replay();
        if (action === "loaded" && typeof value === "string" && typeof success === "boolean") installs.loaded(value, success);
        if (action === "forget" && Array.isArray(value)) installs.forget(value);
    });
    contents.ipc.on("canvas:native-mcp", event => {
        if (event.senderFrame === contents.mainFrame && local(contents.getURL())) sendNativeMcp();
    });
    contents.ipc.on("canvas:theme", (event, value) => {
        if (event.senderFrame !== contents.mainFrame || !local(contents.getURL())) return;
        const theme = normalizeStartupTheme(value);
        if (theme) saveStartupTheme(theme);
    });
    for (const event of ["will-navigate", "will-redirect"]) {
        contents.on(event, (details) => { if (details.isMainFrame && !local(details.url)) details.preventDefault(); });
    }
    contents.setWindowOpenHandler(({ url }) => {
        if (URL.canParse(url) && ["https:", "http:"].includes(new URL(url).protocol) && !local(url)) {
            void shell.openExternal(url).catch(() => dialog.showErrorBox("无法打开链接", "请在浏览器中打开此链接。"));
        }
        return { action: "deny" };
    });
    contents.session.setPermissionRequestHandler((sender, permission, callback, details) => {
        callback(sender === contents && details.isMainFrame && local(details.requestingUrl) && window.isFocused() && ["clipboard-read", "clipboard-sanitized-write", "fullscreen"].includes(permission));
    });
    if (process.platform === "darwin") contents.ipc.on("canvas:updating", event => {
        event.returnValue = !!pendingInstall && event.senderFrame === contents.mainFrame && local(contents.getURL());
    });
    contents.on("will-prevent-unload", (event) => {
        if (pendingInstall && process.platform === "darwin") {
            pendingInstall = undefined;
            updates.blocked();
            return;
        }
        const choice = dialog.showMessageBoxSync(window, {
            type: "warning", message: "工作台还有修改尚未保存。", detail: "可以返回工作台等待保存，或放弃未保存的修改。",
            buttons: ["返回工作台", "放弃修改并离开"], defaultId: 0, cancelId: 0,
        });
        if (choice === 1) event.preventDefault();
        else {
            restarting = false;
            pendingInstall = undefined;
        }
    });
    window.once("show", () => updates.connect(window, local, tray));
    window.once("closed", () => {
        if (host) pendingInstall ??= updates.installOnExit();
        window = undefined;
        if (startup) app.quit();
    });
    await connectDesktopCloud(window, host, origin, () => !startup);
    workbenchUrl = origin;
    if (window && !stopping) loadWorkbench();
}

function showDesktop() {
    if (stopping) return;
    // 启动期间工作台仍隐藏，只唤起已显示的启动画面。
    const target = startup ? BrowserWindow.getAllWindows().find(item => item.isVisible() || item.isMinimized()) : window;
    if (target && !target.isDestroyed()) showWorkbench(target);
}

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on("second-instance", showDesktop);
    app.on("activate", showDesktop);
    void app.whenReady().then(startDesktop).catch(() => {
        dialog.showErrorBox("无法启动无限画布", "请检查启动参数和应用文件后重试。");
        app.quit();
    });
}

function startDesktop() {
    updates = createUpdates(install => {
        if (stopping || pendingInstall || (!window && !startup)) return false;
        if (process.platform === "darwin" && (!host?.connected || installs.busy())) return false;
        pendingInstall = install;
        if (window) window.close();
        else app.quit();
        return true;
    });
    startup = createSplash(updates, () => {
        startup = undefined;
        window.show();
        window.focus();
        void updates.confirmMacVersion().then(updated => {
            if (updated) {
                sendNativeMcp();
                if (Object.values(nativeMcp).includes("error")) dialog.showErrorBox("更新后连接组件异常", "工作区已打开，请检查 CAD 和 SketchUp 的连接状态。");
            }
        }).catch(() => dialog.showErrorBox("更新缓存清理失败", "工作区已打开，请检查应用数据目录的写入权限。"));
    }, loadWorkbench);
    installs = createDesktopInstalls(event => {
        if (window && !window.isDestroyed() && window.webContents.getURL().startsWith(`${workbenchUrl}/`)) {
            window.webContents.send("canvas:install-progress", event);
        }
    }, progress => startup?.("preflight", progress));
    const { values } = parseArgs({
        args: process.argv.slice(process.defaultApp ? 2 : 1), strict: false, allowPositionals: true,
        options: { updated: { type: "boolean" }, "data-dir": { type: "string" }, port: { type: "string" }, "skip-plugins": { type: "boolean" } },
    });
    const args = ["serve"];
    for (const key of ["data-dir", "port"]) if (values[key] !== undefined) args.push(`--${key}`, values[key]);
    if (values["skip-plugins"]) args.push("--skip-plugins");
    const require = createRequire(import.meta.url);
    const appPath = app.getAppPath();
    const runtime = appPath.endsWith(".asar") ? `${appPath}.unpacked` : appPath;
    const cli = app.isPackaged ? join(runtime, "cli") : dirname(require.resolve("@basketikun/infinite-canvas/package.json"));
    host = fork(join(cli, app.isPackaged ? "dist/index.js" : "src/dev.ts"), args, {
        execPath: process.execPath,
        execArgv: app.isPackaged ? [] : ["--import", pathToFileURL(createRequire(join(cli, "package.json")).resolve("tsx")).href],
        env: {
            ...process.env, ELECTRON_RUN_AS_NODE: "1", INFINITE_CANVAS_DESKTOP_HOST: "1",
            INFINITE_CANVAS_DESKTOP_PLUGIN_STATE: join(app.getPath("userData"), "desktop-plugins.json"),
            INFINITE_CANVAS_CAD: join(runtime, "autocad"), INFINITE_CANVAS_SKETCHUP: join(runtime, "sketchup"),
            INFINITE_CANVAS_ROSETTA: process.platform === "darwin" && app.runningUnderARM64Translation ? "1" : "0",
        },
        stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    host.on("message", (message) => {
        if (stopping || !message) return;
        if (message.type === "native-mcp" && Object.hasOwn(nativeMcp, message.mode)) {
            nativeMcp[message.mode] = message.state;
            sendNativeMcp();
        } else if (message.type === "install-progress") {
            installs.receive(message);
        } else if ((message.type === "cad-dialog" || message.type === "sketchup-dialog") && window && !startup) {
            void showNativeDialog(window, message).catch(() => null).then(value => {
                if (host?.connected) host.send({ type: `${message.type}-result`, id: message.id, value });
            });
        } else if (!app.isPackaged && message.type === "restart-desktop" && window && process.connected) {
            if (!restarting) {
                restarting = true;
                window.close();
            }
        } else if (message.type === "failed") {
            startupError = {
                WORKSPACE_LOCKED: "这个工作区已被占用。请先退出正在使用它的 CLI 或桌面版，再重新打开。",
                EADDRINUSE: "启动端口已被占用。请先退出正在运行的工作台，或用 --port 选择其他端口。",
                INVALID_PORT: "端口必须是 1 到 65535 之间的整数。",
            }[message.code];
        } else if (!window && message.type === "ready" && /^http:\/\/127\.0\.0\.1:\d+$/.test(message.url)) {
            startup("workspace");
            void openWorkbench(message.url).catch(() => {
                if (!stopping) { dialog.showErrorBox("无法打开无限画布", "工作台页面未能加载，请重新启动。"); app.quit(); }
            });
        }
    });
    const hostExited = code => {
        if (process.platform === "darwin" && pendingInstall && code !== 0) {
            pendingInstall = undefined;
            dialog.showErrorBox("已取消安装", "本地服务未正常退出，请重新打开并检查工作区后再更新。");
        }
        installs.dispose();
        host = undefined;
        nativeMcp.cad = nativeMcp.sketchup = "error";
        sendNativeMcp();
        if (!stopping) dialog.showErrorBox("本地工作台已停止", startupError ?? "请检查工作区是否可用，然后重新启动。");
        if (stopping && restarting && !pendingInstall && process.connected) {
            process.send("restart-desktop");
        } else if (stopping || startup || !window) app.quit();
    };
    host.once("exit", hostExited);
    host.on("error", () => {
        startupError = "无法启动本地工作台，请检查应用是否完整。";
        if (!host?.pid) hostExited();
    });
}
