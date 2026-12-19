import { dialog, shell } from "electron";

// Only the service can request native file paths. No path-taking API is exposed to the renderer.
export async function cadDialog(window, { action, file, name, title, detail }) {
    if (action === "pick") {
        const result = await dialog.showOpenDialog(window, { title: "打开 CAD 文件（使用工作副本）", properties: ["openFile"], filters: [{ name: "AutoCAD 图纸", extensions: ["dwg", "dxf"] }] });
        return result.filePaths[0];
    }
    if (action === "export") {
        const result = await dialog.showSaveDialog(window, { title: "另存工作副本", defaultPath: name, filters: [{ name: "AutoCAD 图纸", extensions: ["dwg"] }] });
        return result.filePath;
    }
    if (action === "reveal") { shell.showItemInFolder(file); return true; }
    if (action === "install" || action === "approve") {
        const installing = action === "install";
        const result = await dialog.showMessageBox(window, {
            type: installing ? "question" : "warning", defaultId: 0, cancelId: 0,
            buttons: ["取消", installing ? "安装连接组件" : "仅允许这一次"],
            message: installing ? "首次使用需安装 AutoCAD 连接组件" : `${title} · ${name}`,
            detail: installing ? "从 GitHub 和 PyPI 下载并校验 uv、独立 Python 环境及本平台 MCP。不会安装 AutoCAD 或更改系统 Python。"
                : `仅在确认下面的完整操作后允许。原生命令或脚本可能修改其他图纸或本机文件。\n\n${detail}`,
        });
        return result.response === 1;
    }
}
