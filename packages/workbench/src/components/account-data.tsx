import { useEffect, useState, useSyncExternalStore } from "react";
import { openAccountSettings } from "@workbench/features/llmroam/ui";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { LegacyImportPanel } from "@workbench/components/cloud-data";
import { createCloudData, createWorkbenchCloudDataBindings, MissingCloudMediaError, type CloudConflict, type CloudSyncReceipt, type DataAccountAdapter, type DataSession } from "@workbench/services/cloud-data";
import { pauseCloudStorageIfDisabled, useSiteSettings } from "@workbench/services/site-settings";
import { storage } from "@workbench/services/storage/runtime";
import { useCloudSession } from "@workbench/services/cloud/runtime";
import { useUserStore } from "@workbench/features/llmroam/session";

type SyncClient = ReturnType<typeof createCloudData>;
let active: ReturnType<typeof createCloudDataContext> | undefined;

function createCloudDataContext(account: DataAccountAdapter, session: DataSession) {
    const namespace = { key: session.key, userId: session.userId, storage };
    const bindings = createWorkbenchCloudDataBindings();
    const listeners = new Set<() => void>();
    let generation = 0;
    let sync: { client: SyncClient; generation: number } | undefined;
    let retiring: Promise<void> | undefined;
    let disposed = false;
    const publish = (client: SyncClient | undefined) => {
        sync = client ? { client, generation: ++generation } : undefined;
        listeners.forEach((listener) => listener());
    };
    const stopSync = () => {
        if (!sync) return;
        retiring = sync.client.dispose();
        publish(undefined);
        void retiring.then(() => {
            retiring = undefined;
            reconcile();
        });
    };
    const cloudAccount: DataAccountAdapter = {
        ...account,
        async request<T>(path: string, body?: unknown, method?: string, signal?: AbortSignal) {
            try {
                return await account.request<T>(path, body, method, signal);
            } catch (error) {
                if (!signal?.aborted && typeof error === "object" && error && "status" in error && error.status === 403 && "body" in error) {
                    pauseCloudStorageIfDisabled(error.body);
                }
                throw error;
            }
        },
    };
    function reconcile() {
        if (disposed || !session.userId || useSiteSettings.getState().cloudStorageEnabled !== true) {
            stopSync();
            return;
        }
        if (sync || retiring) return;
        publish(createCloudData({
            account: cloudAccount,
            namespace,
            ...bindings,
            async downloadMedia(id, signal) {
                const response = await fetch(`/api/media/${encodeURIComponent(id)}/content`, { credentials: "same-origin", cache: "no-store", signal, headers: storage.cloudSync ? { "X-Canvas-Account": encodeURIComponent(session.userId!) } : undefined });
                if (response.status === 401 && !signal.aborted && session.key === account.getSession().key) useUserStore.getState().clearSession();
                if (response.status === 403) {
                    const body: unknown = await response.json().catch(() => undefined);
                    if (!signal.aborted) pauseCloudStorageIfDisabled(body);
                }
                if (!response.ok) throw new Error(`媒体下载失败（${response.status}）`);
                return response.blob();
            },
        }));
    }
    const unsubscribe = useSiteSettings.subscribe(reconcile);
    reconcile();
    return {
        account, namespace, bindings,
        getSync: () => sync,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        async dispose() {
            disposed = true;
            unsubscribe();
            stopSync();
            await retiring;
        },
    };
}

export function configureCloudData(account: DataAccountAdapter, session: DataSession) {
    const context = createCloudDataContext(account, session);
    active = context;
    return async () => { if (active === context) active = undefined; await context.dispose(); };
}

function CloudSyncControls({ sync }: { sync: SyncClient }) {
    const [busy, setBusy] = useState(false);
    const [receipt, setReceipt] = useState<CloudSyncReceipt>();
    const [conflicts, setConflicts] = useState<Record<string, CloudConflict>>({});
    const [missing, setMissing] = useState<MissingCloudMediaError>();
    const [error, setError] = useState("");

    useEffect(() => {
        let current = true;
        void sync.getConflicts().then((items) => { if (current) setConflicts(items); }).catch((cause) => {
            if (current) setError(cause instanceof Error ? cause.message : "无法读取同步状态");
        });
        return () => { current = false; };
    }, [sync]);

    async function run(action: () => Promise<void>) {
        setBusy(true);
        setError("");
        try { await action(); }
        catch (cause) {
            setMissing(cause instanceof MissingCloudMediaError ? cause : undefined);
            setError(cause instanceof Error ? cause.message : "同步失败，请重试");
        } finally { setBusy(false); }
    }

    return <>
        <p className="text-sm text-muted-foreground">同步先读取云端记录，再上传本地变更。冲突需要手动选择。</p>
        <Button disabled={busy} onClick={() => void run(async () => {
            setReceipt(await sync.syncNow());
            setConflicts(await sync.getConflicts());
            setMissing(undefined);
        })}>立即同步</Button>
        {receipt && <p role="status">已拉取 {receipt.pulled} 项，已上传 {receipt.pushed} 项。</p>}
        {Object.entries(conflicts).map(([key, conflict]) => <div key={key} className="space-y-2 rounded-md border p-3">
            <p>同步冲突 · {conflict.remote.domain} / {conflict.remote.id}</p>
            {(["local", "remote"] as const).map((choice) => <Button key={choice} variant="outline" className="mr-2" disabled={busy || (choice === "local" && !conflict.local)} onClick={() => void run(async () => {
                await sync.resolveConflict(key, choice);
                setConflicts(await sync.getConflicts());
            })}>{choice === "local" ? "保留本地" : "采用云端"}</Button>)}
        </div>)}
        {missing && <label className="block text-sm">选择缺失的媒体原件
            <input type="file" disabled={busy} onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) void run(async () => { await sync.restoreMedia(missing.resource, file); setMissing(undefined); });
            }} />
        </label>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </>;
}

function AccountData({ context }: { context: NonNullable<typeof active> }) {
    const user = useUserStore(state => state.user);
    const sync = useSyncExternalStore(context.subscribe, context.getSync);
    const enabled = useSiteSettings((state) => state.cloudStorageEnabled);
    const settingsError = useSiteSettings((state) => state.error);
    const message = enabled === false ? "站点已暂停云端存储。" : !context.namespace.userId ? "登录后可同步当前账号空间的数据。" :
        settingsError ? "暂时无法读取站点配置，云同步等待确认。" : "正在确认云端存储状态。";
    return <main className="h-full overflow-auto p-6 text-foreground">
        <div className="mx-auto max-w-3xl space-y-6">
            <button type="button" className="cursor-pointer text-sm underline" onClick={() => openAccountSettings()}>返回个人中心</button>
            <h1 className="text-2xl font-semibold">数据管理</h1>
            {storage.kind === "browser" && <LegacyImportPanel account={context.account} namespace={context.namespace} flushLocal={context.bindings.flushLocal} onImported={context.bindings.onImported} />}
            <section aria-label="云同步" className="space-y-3 border-t pt-4">
                <h2 className="text-lg font-medium">云同步</h2>
                {storage.cloudSync && user && <p className="text-sm">同步到 {user.displayName || user.username}（{user.displayId || user.username}）。当前工作区的画布、资产、图片和视频生成记录及原件都会参与同步，包括其他账号下载到本机的作品。</p>}
                {sync ? <CloudSyncControls key={sync.generation} sync={sync.client} /> : <p role="status" className="text-sm text-muted-foreground">{message}</p>}
            </section>
        </div>
    </main>;
}

export function AccountDataPage() {
    useCloudSession();
    return active ? <AccountData key={active.namespace.key} context={active} /> : null;
}
