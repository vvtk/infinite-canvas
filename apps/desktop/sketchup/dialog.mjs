import { dialog, shell } from "electron";

export async function sketchupDialog(window, { action, file, name, session }) {
    const filters = [{ name: "SketchUp 模型", extensions: ["skp"] }];
    if (action === "pick") return (await dialog.showOpenDialog(window, { title: "打开 SketchUp 文件（使用工作副本）", properties: ["openFile"], filters })).filePaths[0];
    if (action === "export") return (await dialog.showSaveDialog(window, { title: "另存 SKP 工作副本", defaultPath: name, filters })).filePath;
    if (action === "reveal") { shell.showItemInFolder(file); return true; }
    if (action === "missing") {
        const { response } = await dialog.showMessageBox(window, {
            type: "info", defaultId: 0, cancelId: 0, buttons: ["取消", "选择程序", "查看官网"],
            message: "未检测到 SketchUp 桌面版", detail: "请安装并激活 SketchUp，或手动指定已安装的 SketchUp 程序。",
        });
        if (response === 2) await shell.openExternal("https://www.sketchup.com/");
        if (response === 1) return (await dialog.showOpenDialog(window, {
            title: "选择 SketchUp 程序", properties: ["openFile"], filters: [{ name: "SketchUp", extensions: [process.platform === "win32" ? "exe" : "app"] }],
        })).filePaths[0];
    }
    if (action === "install") {
        const result = await dialog.showMessageBox(window, {
            type: "warning", defaultId: 0, cancelId: 0, buttons: ["取消", "安装并允许免审批操作"],
            message: `安装 SketchUp ${name} 连接组件`,
            detail: `会话 ${session}\n` + "uv 和 Python 依赖优先从清华、腾讯云镜像下载并校验，网络异常或缺包时可切换到官方源。另需在线安装独立 Python 环境，从 GitHub 下载并校验 sketchup-mcp2，安装无限画布专用 Ruby 扩展。同一年度版本在本机授权后，权限不变的组件更新会自动安装，不再重复询问。若 SketchUp 已运行，请手动重启并按提示启用扩展。\n\n扩展支持删除实体和执行任意 Ruby，操作审批由当前会话的权限设置决定。脚本能访问本机文件、网络及外部程序，可能影响工作副本以外的数据。请仅使用可信模型和资料。",
        });
        return result.response === 1;
    }
}
