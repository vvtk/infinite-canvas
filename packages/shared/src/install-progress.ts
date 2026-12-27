export type InstallStatus = "pending" | "checking" | "downloading" | "installing" | "verifying" | "loading" | "completed" | "failed" | "cancelled";
export type InstallStep = {
    status: InstallStatus;
    stage: string;
    progress?: number;
    received?: number;
    total?: number;
    error?: string;
};
export type InstallTask = InstallStep & {
    id: string;
    pluginId?: string;
    hostInitiated?: boolean;
    name: string;
    kind: "plugin" | "runtime";
    action: "install" | "update";
};
export type InstallReporter = (step: InstallStep) => void;
export type InstallEvent = { tasks: InstallTask[] } | { id: string; step: InstallStep };

export const installing = (task: InstallTask) => !["completed", "failed", "cancelled"].includes(task.status);

export function installSummary(tasks: InstallTask[]) {
    const completed = tasks.filter(t => t.status === "completed").length;
    const failed = tasks.filter(t => t.status === "failed").length;
    const active = tasks.filter(installing);
    const progress = !tasks.length || active.some(t => t.progress == null) ? undefined : Math.floor(
        tasks.reduce((sum, t) => sum + (t.status === "completed" ? 100 : Math.min(99, t.progress ?? 0)), 0) / tasks.length);
    return { active, completed, failed, progress };
}

// 仅按实际完成的步骤和可靠的传输长度计量，不用时间估算进度。
export function installStep(status: InstallStatus, stage: string, done: number, count: number, received?: number, total?: number): InstallStep {
    const progress = received != null && !total ? undefined : Math.floor(100 * (done + (total ? (received ?? 0) / total : 0)) / count);
    return { status, stage, progress, received, total };
}

// 使用结构化的读取接口，供浏览器和本地服务共用，不依赖具体网络实现。
type Download = {
    headers: { get(name: string): string | null };
    body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } } | null;
    arrayBuffer(): Promise<ArrayBuffer>;
};
export async function readInstallBytes(response: Download, report?: (received: number, total?: number) => void) {
    if (!report || !response.body) return new Uint8Array(await response.arrayBuffer());
    const length = Number(response.headers.get("content-length"));
    const total = !response.headers.get("content-encoding") && Number.isSafeInteger(length) && length > 0 ? length : undefined;
    report(0, total);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0, percent = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        chunks.push(value);
        received += value.length;
        if (total && Math.floor(received * 100 / total) > percent) {
            percent = Math.floor(received * 100 / total);
            report(received, received <= total ? total : undefined);
        }
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return bytes;
}
