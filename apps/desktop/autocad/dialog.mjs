import { dialog, shell } from "electron";

// Only the service can request native file paths. No path-taking API is exposed to the renderer.
export async function cadDialog(window, { action, file, name }) {
    if (action === "verify") {
        const result = await dialog.showMessageBox(window, {
            type: "warning", defaultId: 0, cancelId: 0, buttons: ["取消", "已核实，重新连接"],
            message: "上次 AutoCAD 操作结果待核实",
            detail: `请检查 ${name} 和未保存的修改，确认上次操作已结束。重新连接不会重发命令。`,
        });
        return result.response === 1;
    }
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
            detail: `从 GitHub 和 PyPI 下载并校验 uv、独立 Python 环境及 ${mac ? "autocad-mac-mcp" : "multiCAD-mcp"}。不会安装 AutoCAD 或更改系统 Python。`
                + (mac ? "\n\n请按系统提示在「隐私与安全性」允许辅助功能和自动化。在 AutoCAD 中仅授权本应用生成的脚本，不要关闭安全加载。" : ""),
        });
        return result.response === 1;
    }
    if (action === "missing") {
        const result = await dialog.showMessageBox(window, {
            type: "info", defaultId: 0, cancelId: 0, buttons: ["关闭", "查看 Autodesk 官网"],
            message: "未检测到 AutoCAD", detail: "请先通过 Autodesk 安装并激活完整版 AutoCAD，再重新打开图纸。",
        });
        if (result.response === 1) await shell.openExternal("https://www.autodesk.com/products/autocad/overview");
    }
}
