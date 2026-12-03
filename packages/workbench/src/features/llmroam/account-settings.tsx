import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cloud, Database, RefreshCw, UserRound, Wallet } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { useSiteSettings } from "@workbench/services/site-settings";
import { useConfigStore } from "@workbench/stores/use-config-store";
import type { AccountUsage, AccountUsagePeriod } from "../../../../../shared/account-usage";
import { CloudError, fetchAccountOverview, fetchAccountUsage } from "./api";
import { AccountUsageDashboard, formatAccountAmount, panelClass } from "./account-usage-dashboard";
import { revokeAccountCredentials } from "./credentials";
import { initializeAccountSession, loginAccount, useUserStore, type LocalUser } from "./session";
import { getSession } from "./session-context";

const connectionLabels = {
    loading: "正在检查账号会话",
    authenticated: "已连接",
    guest: "尚未登录",
    offline: "账号服务暂时不可用",
};

export function AccountSettings() {
    const section = useConfigStore(state => state.configSelection.accountSection);
    const panel = useRef<HTMLDivElement>(null);
    const { user, status, error } = useUserStore();
    const sessionKey = getSession().key;
    useEffect(() => {
        if (!section || !user) return;
        const frame = requestAnimationFrame(() => {
            const target = panel.current?.querySelector<HTMLElement>(`[data-account-section="${section}"]`);
            target?.focus({ preventScroll: true });
            target?.scrollIntoView({ block: "start" });
        });
        return () => cancelAnimationFrame(frame);
    }, [section, user?.id, sessionKey]);
    return <div ref={panel} className="@container">
        {user ? <SignedInAccount key={sessionKey} user={user} /> : <div className="space-y-4">
            <h2 className="text-base font-semibold">个人中心</h2>
            <p role="status" className="text-sm text-muted-foreground">{connectionLabels[status]}</p>
            <p className="text-sm text-muted-foreground">{error || "登录后查看个人资料、用量和模型授权。"}</p>
            <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={status === "loading"} onClick={() => loginAccount()}>登录</Button>
                {error && <Button type="button" variant="outline" onClick={() => void initializeAccountSession()}>重试连接</Button>}
            </div>
        </div>}
    </div>;
}

function SignedInAccount({ user }: { user: LocalUser }) {
    const { key: sessionKey, admin } = getSession();
    const showStorage = useSiteSettings(state => state.cloudStorageEnabled === true);
    const closeSettings = useConfigStore(state => state.setConfigDialogOpen);
    const queryClient = useQueryClient();
    const [period, setPeriod] = useState<AccountUsagePeriod>("24h");
    const [failedAvatar, setFailedAvatar] = useState("");
    const [confirmRevoke, setConfirmRevoke] = useState(false);
    const [revoking, setRevoking] = useState(false);
    const forceRefresh = useRef(false);
    const profile = useQuery({
        queryKey: ["account-overview", sessionKey],
        queryFn: ({ signal }) => {
            const refresh = forceRefresh.current;
            forceRefresh.current = false;
            return fetchAccountOverview(signal, refresh);
        },
    });
    const usageKey = ["account-usage", sessionKey];
    const usage = useQuery({
        queryKey: [...usageKey, period],
        queryFn: ({ signal }) => fetchAccountUsage(period, signal),
    });
    const days = usage.data?.days ?? queryClient.getQueryData<AccountUsage>([...usageKey, "24h"])?.days
        ?? queryClient.getQueryData<AccountUsage>([...usageKey, "365d"])?.days ?? 365;
    const overview = profile.data;
    useEffect(() => {
        if (overview && getSession().key === sessionKey) useUserStore.getState().setUser({ ...overview.user, id: user.id });
    }, [overview, sessionKey, user.id]);

    const refresh = () => {
        forceRefresh.current = true;
        void profile.refetch();
        void usage.refetch();
    };
    const revoke = async () => {
        setRevoking(true);
        try {
            await revokeAccountCredentials();
            setConfirmRevoke(false);
            toast.success("账号模型凭据已撤销");
        } catch (error) {
            if (!(error instanceof Error) || error.name !== "AbortError") toast.error(error instanceof Error ? error.message : "操作失败");
        } finally {
            setRevoking(false);
        }
    };
    const needsUsageScope = usage.error instanceof CloudError && usage.error.status === 403
        && (usage.error.body as { code?: string } | undefined)?.code === "USAGE_SCOPE_REQUIRED";
    const points = overview?.user.points ?? user.points;
    const usedPoints = overview?.user.usedPoints ?? user.usedPoints;
    const rechargeUrl = overview?.links.rechargeUrl;
    const storage = overview?.storage;
    const percent = storage && storage.quotaBytes > 0 ? Math.max(0, Math.min(100, storage.usedBytes / storage.quotaBytes * 100)) : 0;
    const formatGiB = (bytes: number) => formatAccountAmount(bytes / 1024 ** 3);

    return <div className="space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">个人中心</h2>
            <div className="flex items-center gap-3">
                <span role="status" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden className="size-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400" />{connectionLabels.authenticated}</span>
                <Button type="button" size="sm" variant="outline" disabled={profile.isFetching || usage.isFetching} onClick={refresh}><RefreshCw />刷新资料</Button>
            </div>
        </header>

        <div className="grid gap-3 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
            <div className="flex min-w-0 items-center gap-3 py-1">
                <span className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-full border border-border bg-muted text-muted-foreground">
                    {user.avatarUrl && user.avatarUrl !== failedAvatar ? <img className="size-full object-cover" src={user.avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setFailedAvatar(user.avatarUrl)} /> : <UserRound aria-hidden className="size-7" />}
                </span>
                <div className="min-w-0">
                    <p className="break-words text-base font-semibold">{user.displayName || user.username}</p>
                    <p className="mt-1 break-words text-xs text-muted-foreground">ID：{user.displayId || user.id} · {admin ? "管理员" : "普通用户"}</p>
                </div>
            </div>
            <div className={showStorage ? "grid gap-3 @md:grid-cols-2" : "grid"}>
                <section className={panelClass}>
                    <h3 className="flex items-center gap-2 text-sm font-medium text-muted-foreground"><Wallet aria-hidden className="size-4" />积分余额</h3>
                    <p className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums">{formatAccountAmount(points)} <span className="text-xs font-normal text-muted-foreground">积分</span></p>
                    {rechargeUrl && /^https?:\/\//.test(rechargeUrl) && <Button asChild size="sm" className="mt-2 w-full bg-blue-600 text-white hover:bg-blue-700"><a href={rechargeUrl} target="_blank" rel="noopener noreferrer">钱包 / 充值</a></Button>}
                </section>
                {showStorage && <section className={panelClass}>
                    <h3 className="flex items-center gap-2 text-sm font-medium text-muted-foreground"><Cloud aria-hidden className="size-4" />云存储</h3>
                    <p className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums">{storage ? formatGiB(storage.usedBytes) : "—"} <span className="text-xs font-normal text-muted-foreground">/ {storage ? formatGiB(storage.quotaBytes) : "—"} GiB</span></p>
                    {storage && <div role="progressbar" aria-label="云存储用量" aria-valuenow={percent} aria-valuetext={`${formatGiB(storage.usedBytes)} / ${formatGiB(storage.quotaBytes)} GiB`} className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-blue-500" style={{ width: `${percent}%` }} />
                    </div>}
                    <Link to="/account/data" onClick={() => closeSettings(false)} className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium underline-offset-4 hover:underline"><Database aria-hidden className="size-3.5" />数据管理</Link>
                </section>}
            </div>
        </div>
        {profile.isError && <p role="alert" className="text-sm text-destructive">{profile.error.message}</p>}

        <AccountUsageDashboard period={period} onPeriodChange={setPeriod} days={days} usage={usage.data} usedPoints={usedPoints} requestCount={overview?.user.requestCount}
            loading={usage.isPending} error={usage.error?.message} needsScope={needsUsageScope} onRetry={() => void usage.refetch()} />

        <div className="grid gap-3 @xl:grid-cols-2">
            <section data-account-section="permissions" tabIndex={-1} className={`${panelClass} scroll-mt-4 space-y-2 focus-visible:ring-2 focus-visible:ring-ring`}>
                <h3 className="text-sm font-semibold">账号权限</h3>
                <p className="text-xs text-muted-foreground">模型授权与云端数据访问由当前账号会话和站点权限决定。</p>
                <div className="flex flex-wrap gap-3 text-xs font-medium">
                    {admin && <Link to="/admin" onClick={() => closeSettings(false)} className="underline underline-offset-4">打开管理后台</Link>}
                    {!showStorage && <Link to="/account/data" onClick={() => closeSettings(false)} className="underline underline-offset-4">数据管理</Link>}
                </div>
            </section>
            <section data-account-section="authorization" tabIndex={-1} className={`${panelClass} scroll-mt-4 space-y-2 focus-visible:ring-2 focus-visible:ring-ring`}>
                <h3 className="text-sm font-semibold">模型授权</h3>
                <p className="text-xs text-muted-foreground">撤销账号模型凭据并移除本机账号渠道。再次使用系统渠道时重新获取授权。</p>
                {confirmRevoke ? <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span>确认撤销账号模型凭据？</span>
                    <Button type="button" size="sm" disabled={revoking} variant="destructive" onClick={() => void revoke()}>确认撤销</Button>
                    <Button type="button" size="sm" disabled={revoking} variant="ghost" onClick={() => setConfirmRevoke(false)}>取消</Button>
                </div> : <Button type="button" size="sm" variant="outline" onClick={() => setConfirmRevoke(true)}>撤销模型凭据</Button>}
            </section>
        </div>
    </div>;
}
