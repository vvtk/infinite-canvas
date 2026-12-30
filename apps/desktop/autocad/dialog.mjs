import { app, dialog, shell } from "electron";

// Only the service can request native file paths. No path-taking API is exposed to the renderer.
export async function cadDialog(window, { action, file, name }) {
    if (action === "pick") {
        const result = await dialog.showOpenDialog(window, { title: "打开 CAD 文件（使用工作副本）", properties: ["openFile"], filters: [{ name: "AutoCAD 图纸", extensions: ["dwg", "dxf"] }] });
        return result.filePaths[0];
    }
    if (action === "export") {
        const result = await dialog.showSaveDialog(window, { title: "另存工作副本", defaultPath: name, filters: [{ name: "AutoCAD 图纸", extensions: ["dwg"] }] });
        return result.filePath;
    }
    if (action === "reveal") { shell.showItemInFolder(file); return true; }
    if (action === "install") {
        const mac = process.platform === "darwin";
        const result = await dialog.showMessageBox(window, {
            type: "question", defaultId: 0, cancelId: 0, buttons: ["取消", "安装连接组件"],
            message: "首次使用需安装 AutoCAD 连接组件",
            detail: `uv 和 Python 依赖优先从清华、腾讯云镜像下载并校验，网络异常或缺包时可切换到官方源。另需在线安装独立 Python 环境，从 GitHub 下载并校验 ${mac ? "autocad-mac-mcp" : "multiCAD-mcp"}。不会安装 AutoCAD 或更改系统 Python。`
                + (mac ? "\n\n请按系统提示在「隐私与安全性」允许辅助功能和自动化。在 AutoCAD 中仅授权本应用生成的脚本，不要关闭安全加载。" : ""),
        });
        return result.response === 1;
    }
    if (process.platform === "darwin" && (action === "automation" || action === "accessibility")) {
        const automation = action === "automation";
        const name = automation ? "自动化" : "辅助功能";
        const path = `系统设置 → 隐私与安全性 → ${name}`;
        const result = await dialog.showMessageBox(window, {
            type: "info", defaultId: 0, cancelId: 0, buttons: ["取消", `打开${name}设置`],
            message: `本次 AutoCAD 控制未通过${name}检查。`,
            detail: [path, automation ? "请允许无限画布控制系统事件或 AutoCAD。" : "请允许无限画布使用辅助功能。",
                `当前运行版本：${app.getVersion()}\n程序位置：${app.getPath("exe")}`,
                "如果开关已打开，请核对是否为上面这份应用。保存工作后，完全退出无限画布，从同一位置重开并在原对话继续。无需重置所有权限。",
            ].join("\n\n"),
        });
        if (result.response === 1 && !window.isDestroyed()) {
            try {
                await shell.openExternal(automation ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"
                    : "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility");
            } catch {
                if (!window.isDestroyed()) await dialog.showMessageBox(window, { message: "无法打开系统设置", detail: `请手动前往「${path}」完成授权。` });
            }
        }
        return;
    }
    if (action === "missing") {
        const result = await dialog.showMessageBox(window, {
            type: "info", defaultId: 0, cancelId: 0, buttons: ["关闭", "查看 Autodesk 官网"],
            message: "未检测到 AutoCAD", detail: "请先通过 Autodesk 安装并激活完整版 AutoCAD，再重新打开图纸。",
        });
        if (result.response === 1) await shell.openExternal("https://www.autodesk.com/products/autocad/overview");
    }
}
