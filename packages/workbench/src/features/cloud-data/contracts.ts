import type { StorageAdapter } from "@infinite-canvas/shared/storage";
import { getBrowserDataNamespace } from "@workbench/utils/indexed-db";

export type DataSession = { key: string; userId: string | null; admin: boolean };
/** 由账号入口提供，request 的 path 不包含 /api；不读取或持久化任何凭据。 */
export interface DataAccountAdapter {
    request<T>(path: string, body?: unknown, method?: string, signal?: AbortSignal): Promise<T>;
    getSession(): DataSession;
    subscribe(listener: () => void): () => void;
}
export type DataNamespace = { key: string; userId: string | null; storage: StorageAdapter };

export function assertDataOwner(account: DataAccountAdapter, namespace: DataNamespace, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const session = account.getSession();
    if (session.key !== namespace.key || session.userId !== namespace.userId) throw new Error("账号已切换，请重新打开数据管理");
    if (namespace.storage.kind === "browser") {
        const selected = getBrowserDataNamespace();
        if (!selected || selected.key !== namespace.key || selected.userId !== namespace.userId) throw new Error("请在启动浏览器存储前选择当前账号空间");
    }
}

/** 不清洗后静默发送：含凭据或临时地址的记录要求调用方先恢复为可移植数据。 */
export function assertPortableData(value: unknown): void {
    if (typeof value === "string") {
        if (value.startsWith("blob:")) throw new Error("存在临时媒体地址，请先恢复原件");
        if (/^https?:\/\//i.test(value)) {
            const url = new URL(value);
            if (url.username || url.password || [...url.searchParams.keys()].some((key) => /token|secret|key|auth|signature|credential/i.test(key))) throw new Error("媒体地址含认证参数，请先保存原件");
        }
        return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
        if (/^(api.?key|access.?token|refresh.?token|password|authorization|credential[s]?|cookie|secret|preview|previewUrl|thumbnail)$/i.test(key)) throw new Error("记录包含凭据或本地预览，已停止处理");
        assertPortableData(child);
    }
}
