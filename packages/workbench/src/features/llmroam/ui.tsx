import { useSiteSettings } from "@workbench/services/site-settings";
import { useCanvasPreferencesStore } from "@workbench/stores/use-canvas-preferences-store";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { Dialog, DropdownMenu } from "radix-ui";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { toast } from "sonner";
import { ChartNoAxesColumn, Cloud, KeyRound, LogOut, RefreshCw, ShieldCheck, UserRound, X } from "lucide-react";
import { useConfigStore, type AccountSettingsSection, defaultConfig } from "@workbench/stores/use-config-store";
import { fetchAccountOverview, type AccountOverview } from "./api";
import { loginAccount, initializeAccountSession, useUserStore } from "./session";
import { logoutAccount } from "./cloud-bridge";
import { revokeAccountCredentials } from "./credentials";
import { getSession } from "./session-context";
import { activateSystemChannel, refreshSystemChannel, useSystemChannelStore, systemSelectionKeys, systemPreferenceKeys, updateSystemPreference, resetSystemPreferences, type SystemPreferenceKey } from "./system-channel";

function report(error: unknown) {
    if (error instanceof Error && error.name === "AbortError") return;
    toast.error(error instanceof Error ? error.message : "操作失败");
}
export function openAccountSettings(accountSection?: AccountSettingsSection) {
    useConfigStore.getState().openConfigDialog(false, { tab: "builtin:account", accountSection });
}

export function parseAccountSettingsSection(hash: string): AccountSettingsSection | undefined {
    switch (hash) {
        case "#usage": return "usage";
        case "#permissions": return "permissions";
        case "#authorization": return "authorization";
    }
}

export function AccountActions({ style }: { style?: CSSProperties }) {
    const { user, status, error } = useUserStore();
    const [busy, setBusy] = useState(false);
    const [open, setOpen] = useState(false);
    const [loginOpen, setLoginOpen] = useState(false);
    const [overview, setOverview] = useState<AccountOverview | null>(null);
    const [overviewError, setOverviewError] = useState("");
    const accountAction = useRef<(() => void) | null>(null);
    const selectAccountSection = (section?: AccountSettingsSection) => {
        accountAction.current = () => openAccountSettings(section);
    };
    const sessionKey = getSession().key;
    useEffect(() => {
        if (!open || !user) return;
        const controller = new AbortController();
        setOverview(null);
        setOverviewError("");
        void fetchAccountOverview(controller.signal).then(result => {
            if (controller.signal.aborted || getSession().key !== sessionKey) return;
            setOverview(result);
            useUserStore.getState().setUser({ ...result.user, id: user.id });
        }).catch(error => {
            if (!controller.signal.aborted && getSession().key === sessionKey) setOverviewError(error instanceof Error ? error.message : "用量加载失败");
        });
        return () => controller.abort();
    }, [open, sessionKey, user?.id]);
    const logout = async () => {
        setBusy(true);
        try { await logoutAccount(); } catch (error) { report(error); }
        finally { setBusy(false); }
    };
    const triggerClass = "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm transition hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50";
    const itemClass = "flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50";
    const avatar = user?.avatarUrl ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" className="size-6 rounded-full object-cover" /> : <UserRound className="size-4" />;
    return <div style={style} className="inline-flex items-center gap-1">
        {user ? <DropdownMenu.Root open={open} onOpenChange={setOpen}>
            <DropdownMenu.Trigger asChild>
                <button type="button" className={triggerClass} disabled={busy} aria-label="账号菜单">{avatar}<span className="hidden max-w-24 truncate sm:inline">{user.displayName || user.username}</span></button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
                <DropdownMenu.Content onCloseAutoFocus={() => {
                    const action = accountAction.current;
                    accountAction.current = null;
                    if (action) queueMicrotask(action);
                }} align="end" sideOffset={8} className="workbench-dialog z-[1101] w-[304px] max-w-[calc(100vw-16px)] rounded-2xl border border-border bg-popover p-3 text-popover-foreground shadow-2xl">
                    <DropdownMenu.Label className="flex items-center gap-3 px-2.5 py-2">{avatar}<span className="min-w-0"><span className="block truncate font-medium">{user.displayName || user.username}</span><span className="block text-xs text-muted-foreground">ID：{user.displayId || user.id}</span></span></DropdownMenu.Label>
                    <div className="my-3" aria-live="polite">
                        {overview ? <section className="rounded-xl bg-muted p-3">
                            <div className="text-xs text-muted-foreground">积分余额</div>
                            <div className="mt-1 flex items-end justify-between gap-3">
                                <strong className="text-2xl font-semibold tabular-nums">{overview.user.points.toLocaleString(undefined, { maximumFractionDigits: Math.abs(overview.user.points) >= 1 ? 2 : 4 })}</strong>
                                {/^https?:\/\//i.test(overview.links.rechargeUrl) && <a href={overview.links.rechargeUrl} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-foreground underline-offset-4 hover:underline">充值</a>}
                            </div>
                        </section> : <div role="status" className={`rounded-xl p-3 text-xs ${overviewError ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground"}`}>{overviewError || "正在加载账号用量…"}</div>}
                    </div>
                    <DropdownMenu.Separator className="my-1 h-px bg-border" />
                    <DropdownMenu.Item className={itemClass} onSelect={() => selectAccountSection()}><UserRound className="size-4" />个人中心</DropdownMenu.Item>
                    <DropdownMenu.Item className={itemClass} onSelect={() => selectAccountSection("usage")}><ChartNoAxesColumn className="size-4" />账号用量</DropdownMenu.Item>
                    <DropdownMenu.Item asChild className={itemClass}><Link to="/account/data"><Cloud className="size-4" />云同步 / 数据管理</Link></DropdownMenu.Item>
                    <DropdownMenu.Item className={itemClass} onSelect={() => selectAccountSection("permissions")}><ShieldCheck className="size-4" />账号权限</DropdownMenu.Item>
                    {getSession().admin && <DropdownMenu.Item asChild className={itemClass}><Link to="/admin"><ShieldCheck className="size-4" />管理后台</Link></DropdownMenu.Item>}
                    <DropdownMenu.Item className={itemClass} onSelect={() => selectAccountSection("authorization")}><KeyRound className="size-4" />撤销模型凭据</DropdownMenu.Item>
                    <DropdownMenu.Separator className="my-1 h-px bg-border" />
                    <DropdownMenu.Item disabled={busy} className={`${itemClass} text-destructive`} onSelect={() => void logout()}><LogOut className="size-4" />退出登录</DropdownMenu.Item>
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root> : <Dialog.Root open={loginOpen} onOpenChange={setLoginOpen}>
            <Dialog.Trigger asChild><button type="button" className={triggerClass} disabled={status === "loading"}>{status === "loading" ? "检查登录中" : "登录"}</button></Dialog.Trigger>
            <Dialog.Portal>
                <Dialog.Overlay className="fixed inset-0 z-[1100] bg-black/40" />
                <Dialog.Content className="workbench-dialog fixed left-1/2 top-1/2 z-[1101] flex w-[360px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-7 rounded-lg bg-popover px-9 py-[52px] text-popover-foreground">
                    <Dialog.Title className="sr-only">登录 LLMRoam</Dialog.Title>
                    <Dialog.Description className="sr-only">连接账号以使用系统模型、个人中心和云同步。</Dialog.Description>
                    <img src={`${import.meta.env.BASE_URL}llmroam-logo.png`} alt="" className="size-20 object-contain" />
                    <Button type="button" size="sm" className="w-full font-normal" onClick={() => {
                        setLoginOpen(false);
                        loginAccount();
                    }}>授权登录</Button>
                    <Dialog.Close asChild><button type="button" aria-label="关闭登录" className="absolute right-4 top-4 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-accent-foreground"><X className="size-4" /></button></Dialog.Close>
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>}
        {error && <button type="button" title={error} aria-label={`重试账号连接：${error}`} className={triggerClass} disabled={busy} onClick={() => void initializeAccountSession()}><RefreshCw className="size-4" /><span className="sr-only">重试连接</span></button>}
    </div>;
}

export function AccountSettings() {
    const section = useConfigStore(state => state.configSelection.accountSection);
    const panel = useRef<HTMLDivElement>(null);
    const showStorage = useSiteSettings((state) => state.cloudStorageEnabled === true);
    const { user, status, error } = useUserStore();
    const [overview, setOverview] = useState<AccountOverview | null>(null);
    const [overviewError, setOverviewError] = useState("");
    const [revision, setRevision] = useState(0);
    const [busy, setBusy] = useState(false);
    const [confirmRevoke, setConfirmRevoke] = useState(false);
    const sessionKey = getSession().key;
    useEffect(() => {
        if (!section || !user) return;
        const frame = requestAnimationFrame(() => {
            const target = panel.current?.querySelector<HTMLElement>(`[data-account-section="${section}"]`);
            target?.focus({ preventScroll: true });
            target?.scrollIntoView({ block: "start" });
        });
        return () => cancelAnimationFrame(frame);
    }, [section, user?.id]);
    useEffect(() => {
        const controller = new AbortController();
        setOverview(null);
        setOverviewError("");
        setConfirmRevoke(false);
        if (user) void fetchAccountOverview(controller.signal).then(result => {
            if (controller.signal.aborted || getSession().key !== sessionKey) return;
            setOverview(result);
            useUserStore.getState().setUser({ ...result.user, id: user.id });
        }).catch(error => {
            if (!controller.signal.aborted && getSession().key === sessionKey) setOverviewError(error instanceof Error ? error.message : "资料加载失败");
        });
        return () => controller.abort();
    }, [sessionKey, revision, user?.id]);
    const revoke = async () => {
        setBusy(true);
        try { await revokeAccountCredentials(); setConfirmRevoke(false); toast.success("账号模型凭据已撤销"); }
        catch (error) { report(error); }
        finally { setBusy(false); }
    };
    return <div ref={panel} className="space-y-6">
        {user && <Link className="inline-flex items-center gap-2 text-sm underline" to="/account/data" onClick={() => useConfigStore.getState().setConfigDialogOpen(false)}><Cloud className="size-4" />数据管理</Link>}
        <p role="status" className="text-sm text-muted-foreground">{({ loading: "正在检查账号会话", authenticated: "账号已连接", guest: "尚未登录", offline: "账号服务暂时不可用" })[status]}</p>
        {!user ? <><p className="text-sm text-muted-foreground">{error || "登录后查看个人资料、用量和模型授权。"}</p><div className="flex flex-wrap gap-2">
            <Button disabled={status === "loading"} onClick={() => loginAccount()}>登录</Button>
            {error && <Button variant="outline" onClick={() => void initializeAccountSession()}>重试连接</Button>}
        </div></> : <>
            <section data-account-section="usage" tabIndex={-1} className="scroll-mt-6 focus-visible:ring-2 focus-visible:ring-ring space-y-3 rounded-xl border border-border bg-card p-4">
                <h2 className="font-medium">{user.displayName || user.username}</h2>
                {user.avatarUrl && <img className="size-12 rounded-full" src={user.avatarUrl} alt="账号头像" />}
                <p className="text-sm">ID：{user.displayId || user.id} · {getSession().admin ? "管理员" : "用户"}</p>
                {overview ? <><p>积分：{overview.user.points}</p>{showStorage && <p className="text-sm">云存储用量：{overview.storage.usedBytes.toLocaleString()} / {overview.storage.quotaBytes.toLocaleString()} 字节</p>}{/^https?:\/\//.test(overview.links.rechargeUrl) && <a className="text-sm underline" href={overview.links.rechargeUrl} target="_blank" rel="noopener noreferrer">打开钱包 / 充值</a>}</> : <p role="status">{overviewError || "正在加载账号资料"}</p>}
                <Button variant="outline" onClick={() => setRevision(value => value + 1)}><RefreshCw className="size-4" />刷新资料</Button>
            </section>
            <section data-account-section="permissions" tabIndex={-1} className="scroll-mt-6 focus-visible:ring-2 focus-visible:ring-ring space-y-3 rounded-xl border border-border p-4">
                <h2 className="font-medium">账号权限</h2>
                <p className="text-sm">当前身份：{getSession().admin ? "管理员" : "普通用户"}</p>
                <p className="text-sm text-muted-foreground">模型授权与云端数据访问由当前账号会话和站点权限决定。</p>
                {getSession().admin && <Link className="text-sm underline" to="/admin" onClick={() => useConfigStore.getState().setConfigDialogOpen(false)}>打开管理后台</Link>}
            </section>
            <section data-account-section="authorization" tabIndex={-1} className="scroll-mt-6 focus-visible:ring-2 focus-visible:ring-ring space-y-3 rounded-xl border border-border p-4"><h2 className="font-medium">模型授权</h2><p className="text-sm text-muted-foreground">撤销账号模型凭据并移除本机账号渠道；再次使用系统渠道时重新获取授权。</p>
                {confirmRevoke ? <div className="flex items-center gap-2"><span>确认撤销账号模型凭据？</span><Button disabled={busy} variant="destructive" onClick={() => void revoke()}>确认撤销</Button><Button variant="ghost" disabled={busy} onClick={() => setConfirmRevoke(false)}>取消</Button></div> : <Button variant="outline" onClick={() => setConfirmRevoke(true)}>撤销模型凭据</Button>}
            </section>
        </>}
    </div>;
}

export function AccountSystemChannel() {
    const user = useUserStore(state => state.user);
    const system = useSystemChannelStore();
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (user) void refreshSystemChannel().catch(report);
    }, [user?.id]);
    const activate = async () => {
        setBusy(true);
        try { await activateSystemChannel(); }
        catch (error) { report(error); }
        finally { setBusy(false); }
    };
    const enabledModels = system.snapshot?.data.enabledModels;
    return <div className="space-y-6">
        <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{user ? `账号专用渠道，系统配置版本 ${system.snapshot?.revision ?? "未加载"}` : "登录后获取系统模型与默认配置。"}</p>
            {system.error && <p role="alert" className="text-sm text-destructive">{system.error}</p>}
            <Button disabled={busy || system.loading} onClick={() => user ? void activate() : loginAccount()}>{user ? "使用系统渠道（保留个人设置）" : "登录使用系统渠道"}</Button>
            {enabledModels && <p className="text-sm text-muted-foreground">已启用：{system.snapshot?.data.models.filter(model => enabledModels.includes(model.name)).map(model => model.name).join("、") || "无"}</p>}
        </div>
        {user && system.snapshot && <SystemPreferencesForm />}
    </div>;
}

const preferenceLabels: Record<SystemPreferenceKey, string> = {
    imageModel: "默认生图模型", videoModel: "默认视频模型", textModel: "默认文本模型", audioModel: "默认音频模型",
    quality: "图片质量", size: "图片比例", background: "图片背景", count: "图片数量", canvasImageCount: "画布图片数量",
    videoSize: "视频尺寸", videoSeconds: "视频时长", vquality: "视频质量", videoGenerateAudio: "视频生成音频", videoWatermark: "视频水印", videoMode: "视频模式",
    audioVoice: "音色", audioFormat: "音频格式", audioSpeed: "语速", audioInstructions: "音频指令", reasoningEffort: "推理强度",
};
function SystemPreferencesForm() {
    const { snapshot, overrides, preferencesReady } = useSystemChannelStore();
    const developerMode = useCanvasPreferencesStore(state => state.developerMode);
    const id = useId();
    if (!snapshot) return null;

    const renderField = (field: SystemPreferenceKey) => {
        const value = String(overrides[field] ?? snapshot.data.defaults[field] ?? defaultConfig[field]);
        const overridden = Object.hasOwn(overrides, field);
        const modelField = systemSelectionKeys.some(key => key === field);
        const models = modelField ? snapshot.data.models.filter(model => `${model.capability}Model` === field && snapshot.data.enabledModels.includes(model.name)) : [];
        const choices = field === "reasoningEffort" ? ["auto", "low", "medium", "high", "xhigh"] : field === "videoGenerateAudio" || field === "videoWatermark" ? ["true", "false"] : null;
        const fieldId = `${id}-${field}`;
        const update = (next: string | undefined) => void updateSystemPreference(field, next).catch(report);
        return <div key={field} className="min-w-0 space-y-2 text-sm">
            <label htmlFor={fieldId} className="mb-2 block w-fit leading-[22px]">{preferenceLabels[field]} {developerMode && <span className="text-xs text-muted-foreground">{overridden ? "个人覆盖" : "跟随系统"}</span>}</label>
            {modelField ? (
                <Select disabled={!preferencesReady} value={value ? `model:${value}` : "none"} onValueChange={next => update(next === "none" ? "" : next.slice("model:".length))}>
                    <SelectTrigger id={fieldId} className="w-full min-w-0"><SelectValue /></SelectTrigger>
                    <SelectContent>
                        <SelectItem value="none">不选择模型</SelectItem>
                        {value && !models.some(model => model.name === value) && <SelectItem disabled value={`model:${value}`}>{value}（当前不可用）</SelectItem>}
                        {models.map(model => <SelectItem key={model.name} value={`model:${model.name}`}>{model.name}</SelectItem>)}
                    </SelectContent>
                </Select>
            ) : choices ? (
                <Select disabled={!preferencesReady} value={value} onValueChange={update}>
                    <SelectTrigger id={fieldId} className="w-full min-w-0"><SelectValue /></SelectTrigger>
                    <SelectContent>{choices.map(option => <SelectItem key={option} value={option}>{option}</SelectItem>)}</SelectContent>
                </Select>
            ) : <Input id={fieldId} disabled={!preferencesReady} value={value} onChange={event => update(event.target.value)} />}
            {overridden && <Button variant="ghost" size="sm" disabled={!preferencesReady} onClick={() => update(undefined)}>恢复系统默认</Button>}
        </div>;
    };

    return <section aria-labelledby={`${id}-heading`} className="generation-workspace-controls space-y-8 border-t border-border pt-6">
        <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id={`${id}-heading`} className="text-base font-semibold">生成偏好</h3>
                <Button variant="ghost" disabled={!preferencesReady} onClick={() => void resetSystemPreferences().catch(report)}>全部恢复系统默认</Button>
            </div>
            <p className="text-sm text-muted-foreground">设置保存在当前账号的本机浏览器。未覆盖项跟随系统默认值，自动应用时跳过私人渠道。</p>
        </div>
        <div className="space-y-3">
            <h4 className="text-sm font-semibold">默认模型</h4>
            <div className="grid gap-x-4 gap-y-8 md:grid-cols-2">{systemSelectionKeys.map(renderField)}</div>
        </div>
        <div className="space-y-3">
            <h4 className="text-sm font-semibold">生成参数</h4>
            <div className="grid gap-4 md:grid-cols-2">{systemPreferenceKeys.map(renderField)}</div>
        </div>
    </section>;
}
