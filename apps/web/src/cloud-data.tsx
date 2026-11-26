import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { LegacyImportPanel } from "@infinite-canvas/workbench/components/cloud-data";
import { createCloudData, createWorkbenchCloudDataBindings, MissingCloudMediaError, type CloudConflict, type CloudSyncReceipt, type DataAccountAdapter, type DataNamespace, type DataSession } from "@infinite-canvas/workbench/services/cloud-data";
import { storage } from "@infinite-canvas/workbench/services/storage/runtime";

let active: { account: DataAccountAdapter; namespace: DataNamespace; bindings: ReturnType<typeof createWorkbenchCloudDataBindings>; sync?: ReturnType<typeof createCloudData> } | undefined;

export function configureCloudData(account: DataAccountAdapter, session: DataSession) {
    const namespace = { key: session.key, userId: session.userId, storage };
    const bindings = createWorkbenchCloudDataBindings();
    const sync = session.userId ? createCloudData({
        account,
        namespace,
        ...bindings,
        async downloadMedia(id, signal) {
            const response = await fetch(`/api/media/${encodeURIComponent(id)}/content`, { credentials: "same-origin", cache: "no-store", signal });
            if (!response.ok) throw new Error(`媒体下载失败（${response.status}）`);
            return response.blob();
        },
    }) : undefined;
    active = { account, namespace, bindings, sync };
    return async () => { active = undefined; await sync?.dispose(); };
}

export function AccountDataPage({ syncDisabled }: { syncDisabled?: boolean }) {
    const context = active;
    const sync = syncDisabled ? undefined : context?.sync;
    const [busy, setBusy] = useState(false);
    const [receipt, setReceipt] = useState<CloudSyncReceipt>();
    const [conflicts, setConflicts] = useState<Record<string, CloudConflict>>({});
    const [missing, setMissing] = useState<MissingCloudMediaError>();
    const [error, setError] = useState("");

    useEffect(() => {
        if (!sync) return;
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

    if (!context) return null;
    return <main className="h-full overflow-auto p-6 text-foreground">
        <div className="mx-auto max-w-3xl space-y-6">
            <Link to="/account" className="text-sm underline">返回个人中心</Link>
            <h1 className="text-2xl font-semibold">数据管理</h1>
            <LegacyImportPanel account={context.account} namespace={context.namespace} flushLocal={context.bindings.flushLocal} onImported={context.bindings.onImported} />
            <section aria-label="云同步" className="space-y-3 border-t pt-4">
                <h2 className="text-lg font-medium">云同步</h2>
                {sync ? <>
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
                </> : <p className="text-sm text-muted-foreground">{syncDisabled ? "站点已暂停云端存储。" : "登录后可同步当前账号空间的数据。"}</p>}
                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            </section>
        </div>
    </main>;
}
