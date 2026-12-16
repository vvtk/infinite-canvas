import { useSyncExternalStore } from "react";
import type { LibraryItem } from "./admin";

/** 由 Web 和桌面入口绑定账号，独立 CLI 不初始化。 */
export type CloudSession = { key: string; userId: string | null; admin: boolean };
export interface CloudWebAdapter {
    mode: "cloud-web" | "desktop";
    request<T>(path: string, body?: unknown, method?: string, signal?: AbortSignal): Promise<T>;
    getSession(): CloudSession;
    subscribe(listener: () => void): () => void;
    /** 由画布迁移任务实现，必须创建独立媒体副本并等待保存回执。 */
    openWorkflow?(item: LibraryItem, intent: "preview" | "copy" | "edit"): Promise<void>;
    createWorkflow?(): Promise<void>;
    /** 主入口显式下载 SKILL.md；用户在 Agent 中手动导入，不调用旧 Agent skills 接口。 */
    saveSkill?(item: LibraryItem): Promise<void>;
    /** 数据任务提供：创建当前账号的独立素材副本并等待持久化。 */
    saveAsset?(item: LibraryItem): Promise<void>;
    usePrompt?(item: LibraryItem): Promise<void>;
    systemChannelChanged?(): Promise<void>;
}
let adapter: CloudWebAdapter | undefined;
let unsubscribe: (() => void) | undefined;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };
export function initializeCloudWeb(next: CloudWebAdapter) {
    unsubscribe?.();
    adapter = next;
    unsubscribe = next.subscribe(emit);
    emit();
    return () => {
        if (adapter !== next) return;
        unsubscribe?.();
        unsubscribe = undefined;
        adapter = undefined;
        emit();
    };
}
export function getCloudWeb() { return adapter; }
export function cloudSessionKey() {
    const session = adapter?.getSession();
    return session ? JSON.stringify([session.key, session.userId, session.admin]) : "disabled";
}
export function useCloudSession() {
    useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, cloudSessionKey, () => "disabled");
    return adapter?.getSession();
}
export function assertCloudSession(expected?: string, admin = false): string {
    if (!adapter || admin && adapter.mode !== "cloud-web") throw new Error("此功能需要在网站中打开");
    const session = adapter.getSession();
    if (expected !== undefined && expected !== cloudSessionKey()) throw new Error("账号已变化，请重新操作");
    if (admin && (!session.userId || !session.admin)) throw new Error("需要管理员权限");
    return cloudSessionKey();
}
export async function cloudRequest<T>(path: string, body?: unknown, method?: string, signal?: AbortSignal, admin = false): Promise<T> {
    const key = assertCloudSession(undefined, admin);
    const controller = new AbortController();
    const stop = adapter!.subscribe(() => { if (cloudSessionKey() !== key) controller.abort(); });
    try {
        const result = await adapter!.request<T>(path, body, method ?? (body === undefined ? "GET" : "POST"), signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
        assertCloudSession(key, admin);
        return result;
    } finally { stop(); }
}
