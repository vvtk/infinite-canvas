import { useEffect, useRef, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { assertDataOwner, type DataAccountAdapter, type DataNamespace } from "@workbench/features/cloud-data/contracts";
import { importLegacyBrowserData, scanLegacyBrowserImport, type LegacyImportPlan, type LegacyImportReceipt } from "@workbench/services/legacy-import";

/** 独立入口；宿主在账号空间就绪后挂载，不在启动时自动扫描或导入。 */
export function LegacyImportPanel({ account, namespace, onImported, flushLocal }: {
    account: DataAccountAdapter;
    namespace: DataNamespace;
    onImported?: (receipt: LegacyImportReceipt) => void | Promise<void>;
    flushLocal?: () => Promise<void>;
}) {
    const [plan, setPlan] = useState<LegacyImportPlan>();
    const [receipt, setReceipt] = useState<LegacyImportReceipt>();
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [stale, setStale] = useState(false);
    const operation = useRef<AbortController | null>(null);
    const recovered = useRef(new Map<string, Blob>());
    const source = namespace.userId === null ? "infinite-canvas" : `infinite-canvas:account:${namespace.userId}`;
    useEffect(() => {
        setPlan(undefined); setReceipt(undefined); setStale(false); setBusy(false);
        recovered.current.clear();
        const unsubscribe = account.subscribe(() => {
            try { assertDataOwner(account, namespace); }
            catch { operation.current?.abort(); setStale(true); setPlan(undefined); setError("账号已切换，请重新打开数据管理"); }
        });
        return () => { unsubscribe(); operation.current?.abort(); };
    }, [account, namespace]);

    async function run(confirm: boolean) {
        if (operation.current) return;
        const controller = new AbortController();
        operation.current = controller;
        const signal = controller.signal;
        setBusy(true); setError("");
        try {
            assertDataOwner(account, namespace, signal);
            if (confirm && plan) {
                await flushLocal?.();
                assertDataOwner(account, namespace, signal);
                const result = await importLegacyBrowserData(plan, namespace.storage, {
                    userId: namespace.userId, assertOwner: () => assertDataOwner(account, namespace, signal),
                }, signal);
                assertDataOwner(account, namespace, signal);
                setReceipt(result); await onImported?.(result);
            } else {
                const result = await scanLegacyBrowserImport(source, {
                    userId: namespace.userId,
                    recoverMedia: async ({ collection, key }) => recovered.current.get(`${collection}/${key}`) ?? null,
                }, signal);
                assertDataOwner(account, namespace, signal);
                setPlan(result); setReceipt(undefined);
            }
        } catch (cause) {
            if (!signal.aborted) setError(cause instanceof Error ? cause.message : "处理失败，请重试");
        } finally { if (operation.current === controller) { operation.current = null; setBusy(false); } }
    }

    return <section aria-label="旧版数据导入" className="space-y-4 text-foreground">
        <h2 className="text-lg font-medium">旧版数据导入</h2>
        <p className="text-sm text-muted-foreground">仅导入当前{namespace.userId === null ? "访客" : "账号"}的画布、素材和图片/视频生成历史。旧库只读，保留原 ID 与时间；已存在或已导入的记录跳过。旧聊天、执行任务和凭据不导入。</p>
        <p className="break-all text-sm">来源：{source} → 当前 v1 空间</p>
        <Button disabled={busy || stale} onClick={() => void run(false)}>扫描并预览</Button>
        {plan && <div className="space-y-3">
            <p>可导入画布 {plan.projects.length} 项，素材 {plan.assets.length} 项，生成历史 {plan.histories.length} 项，问题 {plan.issues.length} 项。</p>
            <ul className="max-h-64 overflow-auto text-sm">
                {plan.projects.map(({ install }) => install.target.kind === "canvas" && <li key={`p:${install.target.document.id}`}>画布：{install.target.document.title}（{install.target.document.id}）</li>)}
                {plan.assets.map(({ asset }) => <li key={`a:${asset.id}`}>素材：{asset.title}（{asset.id}）</li>)}
                {plan.histories.map(({ record }) => <li key={`${record.domain}:${record.id}`}>{record.domain === "image-workbench" ? "图片" : "视频"}历史：{String(record.data?.title ?? "")}（{record.id}，{String(record.data?.status ?? "")}）</li>)}
                {plan.issues.map((issue, i) => <li key={`i:${i}`}>{issue}</li>)}
            </ul>
            {plan.missingMedia.length > 0 && <div className="space-y-2">
                <p className="text-sm">缺少原件的整项已跳过。请选择对应原文件后重新扫描；不会修改旧库。旧库没有校验值，请自行核对文件内容。</p>
                {plan.missingMedia.map(({ collection, key }) => <label className="block text-sm" key={`${collection}/${key}`}>
                    {collection}/{key}
                    <input aria-label={`恢复 ${collection}/${key}`} type="file" disabled={busy || stale} onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) recovered.current.set(`${collection}/${key}`, file);
                    }} />
                </label>)}
            </div>}
            <Button disabled={busy || stale || !!receipt || plan.projects.length + plan.assets.length + plan.histories.length === 0} onClick={() => void run(true)}>确认导入以上可用记录</Button>
        </div>}
        {busy && <p role="status">正在处理… <button type="button" onClick={() => operation.current?.abort()}>取消</button></p>}
        {error && <p role="alert">{error}</p>}
        {receipt && <div role="status" className="space-y-2">
            <p>导入回执：已导入 {receipt.imported}，已跳过 {receipt.skipped}，失败 {receipt.failed.length}。可重新扫描重试；已有目标不会覆盖。</p>
            {receipt.failed.map((item, i) => <p key={i}>{item.id}：{item.message}</p>)}
        </div>}
    </section>;
}
