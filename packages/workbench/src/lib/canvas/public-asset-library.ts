import type { CanvasAssetInput } from "@infinite-canvas/plugin-sdk";
import { registerPublicCanvasAssetReader } from "./canvas-asset-transfer";

export interface PublicCanvasAssetItem {
    id: string;
    title: string;
    kind: CanvasAssetInput["kind"];
    description?: string;
    coverUrl?: string;
}
export interface PublicCanvasAssetLibrary {
    /** 退出、换号或权限失效时中断。 */
    signal: AbortSignal;
    list(query: string, page: number, signal: AbortSignal): Promise<{ items: PublicCanvasAssetItem[]; hasMore: boolean }>;
    /** 返回原件 URL（文本返回 content），不能只提供公共 storageKey。 */
    read(id: string, signal: AbortSignal): Promise<CanvasAssetInput>;
}
let library: PublicCanvasAssetLibrary | undefined;
let release: (() => void) | undefined;
const listeners = new Set<() => void>();
export const getPublicCanvasAssetLibrary = () => library;
export const subscribePublicCanvasAssetLibrary = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

/** 列表与既有公共素材读取器一起注册，卸载时取消列表、原件读取和未完成插入。 */
export function registerPublicCanvasAssetLibrary(adapter: PublicCanvasAssetLibrary) {
    release?.();
    if (adapter.signal.aborted) return () => {};
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, adapter.signal]);
    const current: PublicCanvasAssetLibrary = {
        signal,
        list: (query, page, caller) => adapter.list(query, page, AbortSignal.any([signal, caller])),
        read: (id, caller) => adapter.read(id, AbortSignal.any([signal, caller])),
    };
    const unregisterReader = registerPublicCanvasAssetReader(async (id, caller) => {
        const active = AbortSignal.any([signal, caller]);
        active.throwIfAborted();
        const asset = await current.read(id, active);
        active.throwIfAborted();
        return asset;
    });
    const dispose = () => {
        controller.abort();
        adapter.signal.removeEventListener("abort", dispose);
        unregisterReader();
        if (library !== current) return;
        library = undefined;
        release = undefined;
        for (const listener of listeners) listener();
    };
    library = current;
    release = dispose;
    adapter.signal.addEventListener("abort", dispose, { once: true });
    for (const listener of listeners) listener();
    return dispose;
}
