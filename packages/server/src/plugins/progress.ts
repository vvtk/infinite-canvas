import { randomUUID } from "node:crypto";
import type { InstallReporter, InstallStep, InstallTask } from "@infinite-canvas/shared/install-progress";

// 桌面宿主进程只服务一个工作区。先占用待预装项，避免排到它之前用户又发起同一安装。
const preparing = new Map<string, InstallTask>();

export function isPreparing(pluginId: string, kind?: InstallTask["kind"], except?: string) {
    return [...preparing.values()].some(t => t.pluginId === pluginId && (!kind || t.kind === kind) && t.id !== except);
}

export function installReporter(id?: string): InstallReporter | undefined {
    if (!id) return;
    return step => {
        if (["loading", "completed", "cancelled", "failed"].includes(step.status)) preparing.delete(id);
        if (process.connected) process.send?.({ type: "install-progress", id, step });
    };
}

export function pendingInstall(pluginId: string, kind: InstallTask["kind"], name: string): InstallTask {
    return { id: `${kind}:${randomUUID()}`, hostInitiated: true, pluginId, kind, action: "install", name, status: "pending", stage: "等待安装", progress: 0 };
}

export function publishInstalls(tasks: InstallTask[], preflight = false) {
    if (preflight) for (const task of tasks) preparing.set(task.id, task);
    if (process.connected) process.send?.({ type: "install-progress", tasks, preflight });
}

export function finishPreflight(tasks: InstallTask[], aborted: boolean) {
    for (const task of tasks) {
        if (preparing.has(task.id)) installReporter(task.id)!(aborted ? { status: "cancelled", stage: "已取消" }
            : { status: "failed", stage: "安装失败", error: "组件准备未完成，请重新启动后重试。" });
    }
}

// 首次连接时补装的运行时也使用宿主任务；预装时沿用已经登记的任务。
export function runtimeInstall(pluginId: string, name: string, existing?: InstallReporter) {
    if (existing) return existing;
    const task = pendingInstall(pluginId, "runtime", name);
    publishInstalls([task]);
    return installReporter(task.id)!;
}

export const arm64Required = "检测到您的 Mac 使用 Apple 芯片，但当前安装的是 Intel 版无限画布。请下载安装 Apple Silicon（ARM64）版本后重试。";

export const mirrorErrors = {
    uv: "uv 下载失败，已尝试清华镜像、腾讯云镜像和 GitHub 官方源。请检查网络或代理设置后重试。",
    dependencies: "Python 依赖下载失败，已尝试清华镜像、腾讯云镜像和 PyPI 官方源。请检查网络或代理设置后重试。",
    missing: "未找到适用于当前环境的 Python 依赖预编译包，请核对系统架构和桌面版版本。",
    environment: "Python 依赖同步失败，请检查运行环境或依赖冲突。",
    storage: "Python 依赖写入失败，请检查目录权限和磁盘空间。",
    cacheRead: "uv 缓存读取失败，请检查目录权限和磁盘空间",
    cacheWrite: "uv 缓存写入失败，请检查目录权限和磁盘空间",
};

// 安装异常可能含命令行、私有目录和请求地址，只传固定提示和 HTTP 状态码。
export function runtimeFailed(reason: unknown, aborted: boolean): InstallStep {
    if (aborted) return { status: "cancelled", stage: "已取消" };
    const message = reason instanceof Error ? reason.message : "";
    const http = message.match(/\bHTTP [45]\d{2}\b/)?.[0];
    let error = "请检查网络和磁盘空间后重试。";
    if (message === arm64Required || Object.values(mirrorErrors).includes(message)) error = message;
    else if (message.includes("组件校验失败")) error = "组件完整性校验失败，已停止安装。";
    else if (message.includes("Python 依赖与当前环境不兼容")) error = "Python 依赖与当前环境不兼容，请核对系统架构和桌面版版本。";
    else if (message.includes("网络请求失败")) error = "无法连接下载源，请检查网络或代理设置。";
    else if (/ENOTFOUND|EAI_AGAIN/.test(message)) error = "无法解析下载地址，请检查 DNS 或代理设置。";
    else if (/ECONNREFUSED|ETIMEDOUT/.test(message)) error = "无法连接下载源，请检查网络或代理设置。";
    else if (http) error = `下载源返回 ${http}，请稍后重试。`;
    else if (message.includes("解压失败")) error = "解压失败，请检查目录权限和磁盘空间。";
    else if (message.includes("MCP 检查失败")) error = "MCP 自检未通过，请检查安装诊断。";
    return { status: "failed", stage: "安装失败", error };
}

export const installed = { status: "completed", stage: "已安装", progress: 100 } as const;
