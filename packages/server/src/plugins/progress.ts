import { randomUUID } from "node:crypto";
import type { InstallReporter, InstallTask } from "@infinite-canvas/shared/install-progress";

export function installReporter(id?: string): InstallReporter | undefined {
    if (!id) return;
    return step => {
        if (process.connected) process.send?.({ type: "install-progress", id, step });
    };
}

export function pendingInstall(pluginId: string, kind: InstallTask["kind"], name: string): InstallTask {
    return { id: `${kind}:${randomUUID()}`, pluginId, kind, action: "install", name, status: "pending", stage: "等待安装", progress: 0 };
}

export function publishInstalls(tasks: InstallTask[], preflight = false) {
    if (process.connected) process.send?.({ type: "install-progress", tasks, preflight });
}

// 首次连接时补装的运行时也使用宿主任务；预装时沿用已经登记的任务。
export function runtimeInstall(pluginId: string, name: string, existing?: InstallReporter) {
    if (existing) return existing;
    const task = pendingInstall(pluginId, "runtime", name);
    publishInstalls([task]);
    return installReporter(task.id)!;
}

export const runtimeFailed = { status: "failed", stage: "安装失败", error: "连接组件安装未完成，请检查网络和磁盘空间后重试。" } as const;
export const installed = { status: "completed", stage: "已安装", progress: 100 } as const;
