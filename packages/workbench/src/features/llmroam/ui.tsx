import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { toast } from "sonner";
import { LogIn, LogOut, RefreshCw, ShieldCheck, UserRound } from "lucide-react";
import { useConfigStore, createModelChannel, createModelGroup, updateChannels, defaultConfig } from "@workbench/stores/use-config-store";
import { channels } from "@workbench/services/channels/runtime";
import { guessCapability } from "@workbench/lib/model-utils";
import { fetchAccountOverview, type AccountOverview } from "./api";
import { loginAccount, initializeAccountSession, useUserStore } from "./session";
import { logoutAccount } from "./cloud-bridge";
import { accountChannelPrefix, revokeAccountCredentials } from "./credentials";
import { getSession, getSessionSignal } from "./session-context";
import { activateSystemChannel, refreshSystemChannel, useSystemChannelStore, systemSelectionKeys, systemPreferenceKeys, updateSystemPreference, resetSystemPreferences, type SystemPreferenceKey } from "./system-channel";

function report(error: unknown) {
    if (error instanceof Error && error.name === "AbortError") return;
    toast.error(error instanceof Error ? error.message : "操作失败");
}
export function AccountActions({ style }: { style?: CSSProperties }) {
    const { user, status, error } = useUserStore();
    const [busy, setBusy] = useState(false);
    const logout = async () => {
        setBusy(true);
        try { await logoutAccount(); } catch (error) { report(error); }
        finally { setBusy(false); }
    };
    return <div style={style} className="flex items-center gap-2 text-sm">
        {user ? <>
            <Link className="inline-flex items-center gap-1 hover:underline" to="/account"><UserRound className="size-4" />{user.displayName || user.username}</Link>
            {(user.isAdmin || (user.role ?? 0) >= 10) && <Link to="/admin" aria-label="管理后台"><ShieldCheck className="size-4" /></Link>}
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void logout()}><LogOut className="size-4" />退出</Button>
        </> : <Button variant="ghost" size="sm" disabled={status === "loading"} onClick={() => loginAccount()}><LogIn className="size-4" />{status === "loading" ? "检查登录中" : "登录 LLMRoam"}</Button>}
        {error && <><span role="status" className="text-destructive">{error}</span><Button variant="ghost" size="sm" disabled={busy} onClick={() => void initializeAccountSession()}>重试连接</Button></>}
    </div>;
}

export function AccountPage({ hidePrivateChannels = false, dataManagementLink }: {
    hidePrivateChannels?: boolean;
    dataManagementLink?: ReactNode;
} = {}) {
    const { user, status, error } = useUserStore();
    const [overview, setOverview] = useState<AccountOverview | null>(null);
    const [overviewError, setOverviewError] = useState("");
    const [revision, setRevision] = useState(0);
    const [busy, setBusy] = useState(false);
    const [confirmRevoke, setConfirmRevoke] = useState(false);
    const sessionKey = getSession().key;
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
    }, [sessionKey, revision]);
    const revoke = async () => {
        setBusy(true);
        try { await revokeAccountCredentials(); setConfirmRevoke(false); toast.success("账号模型凭据已撤销"); }
        catch (error) { report(error); }
        finally { setBusy(false); }
    };
    return <main className="h-full overflow-auto p-6 text-foreground"><div className="mx-auto max-w-3xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-2xl font-semibold">个人中心</h1>
            {dataManagementLink}
        </div>
        <AccountActions />
        <p role="status" className="text-sm text-muted-foreground">{({ loading: "正在检查账号会话", authenticated: "账号已连接", guest: "尚未登录", offline: "账号服务暂时不可用" })[status]}</p>
        {!user ? <><p className="text-sm text-muted-foreground">{error || "登录后查看个人资料和账号模型渠道。"}</p><Button onClick={() => void initializeAccountSession()}>重试连接</Button></> : <>
            <section className="space-y-3 rounded-xl border border-border bg-card p-4">
                <h2 className="font-medium">{user.displayName || user.username}</h2>
                {user.avatarUrl && <img className="size-12 rounded-full" src={user.avatarUrl} alt="账号头像" />}
                <p className="text-sm">ID：{user.displayId || user.id} · {getSession().admin ? "管理员" : "用户"}</p>
                {overview ? <><p>积分：{overview.user.points}</p><p className="text-sm">云存储用量：{overview.storage.usedBytes.toLocaleString()} / {overview.storage.quotaBytes.toLocaleString()} 字节</p>{/^https?:\/\//.test(overview.links.rechargeUrl) && <a className="text-sm underline" href={overview.links.rechargeUrl} target="_blank" rel="noopener noreferrer">打开钱包 / 充值</a>}</> : <p role="status">{overviewError || "正在加载账号资料"}</p>}
                <Button variant="outline" onClick={() => setRevision(value => value + 1)}><RefreshCw className="size-4" />刷新资料</Button>
            </section>
            <section className="space-y-3 rounded-xl border border-border p-4"><h2 className="font-medium">模型授权</h2><p className="text-sm text-muted-foreground">撤销后移除本机账号渠道凭据；再次使用系统渠道时重新获取授权。</p>
                {confirmRevoke ? <div className="flex items-center gap-2"><span>确认撤销账号模型凭据？</span><Button disabled={busy} variant="destructive" onClick={() => void revoke()}>确认撤销</Button><Button variant="ghost" disabled={busy} onClick={() => setConfirmRevoke(false)}>取消</Button></div> : <Button variant="outline" onClick={() => setConfirmRevoke(true)}>撤销模型凭据</Button>}
            </section>
        </>}
        <AccountChannels hidePrivateChannels={hidePrivateChannels} />
    </div></main>;
}

export function AccountChannels({ hidePrivateChannels = false }: { hidePrivateChannels?: boolean } = {}) {
    const user = useUserStore(state => state.user);
    const configured = useConfigStore(state => state.config.channels);
    const system = useSystemChannelStore();
    const privateRequest = useRef<AbortController | null>(null);
    useEffect(() => () => { privateRequest.current?.abort(); }, []);
    const [name, setName] = useState("");
    const [baseUrl, setBaseUrl] = useState("");
    const [apiKey, setApiKey] = useState("");
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (user) void refreshSystemChannel().catch(report);
    }, [user?.id]);
    const run = async (action: () => Promise<unknown>) => {
        setBusy(true);
        try { await action(); } catch (error) { report(error); }
        finally { setBusy(false); }
    };
    const addPrivate = async () => {
        const url = new URL(baseUrl.trim());
        if (!["http:", "https:"].includes(url.protocol)) throw new Error("服务地址需使用 HTTP 或 HTTPS");
        const group = createModelGroup({ name: "私人密钥", apiKey: apiKey.trim() });
        const channel = createModelChannel({ name: name.trim() || url.hostname, baseUrl: url.href.replace(/\/$/, ""), groups: [group] });
        await updateChannels([...useConfigStore.getState().config.channels, channel]);
        setApiKey("");
        privateRequest.current?.abort();
        const controller = new AbortController();
        privateRequest.current = controller;
        const signal = AbortSignal.any([controller.signal, getSessionSignal()]);
        // The saved channel must exist before the server adapter can list its models.
        const models = await channels.listModels(channel, group, "openai", signal);
        signal.throwIfAborted();
        const latest = useConfigStore.getState().config.channels;
        await updateChannels(latest.map(item => item.id === channel.id ? { ...item, groups: item.groups.map(entry => entry.id === group.id ? { ...entry, models: models.map(model => ({ name: model, capability: guessCapability(model) })) } : entry) } : item));
        setName(""); setBaseUrl("");
        toast.success("私人渠道已保存");
    };
    return <section className="space-y-4 rounded-xl border border-border p-4">
        <h2 className="font-medium">系统渠道</h2>
        <p className="text-sm text-muted-foreground">{user ? `账号专用渠道，系统配置版本 ${system.snapshot?.revision ?? "未加载"}` : "登录后获取系统模型与默认配置。"}</p>
        {system.error && <p role="alert" className="text-sm text-destructive">{system.error}</p>}
        <Button disabled={busy || system.loading} onClick={() => user ? void run(activateSystemChannel) : loginAccount()}>{user ? "使用系统渠道（保留个人设置）" : "登录使用系统渠道"}</Button>
        {system.snapshot && <p className="text-sm text-muted-foreground">已启用：{system.snapshot.data.models.filter(model => system.snapshot!.data.enabledModels.includes(model.name)).map(model => model.name).join("、") || "无"}</p>}
        {user && system.snapshot && <SystemPreferencesForm />}
        {!hidePrivateChannels && <>
        <h2 className="border-t border-border pt-4 font-medium">私人渠道</h2>
        <p className="text-sm text-muted-foreground">私人渠道通过当前运行环境的渠道接口保存，可在渠道设置中编辑分组、模型和调用脚本。</p>
        {configured.filter(channel => !channel.id.startsWith(accountChannelPrefix)).map(channel => <div key={channel.id} className="flex items-center justify-between gap-2 text-sm"><span>{channel.name} · {channel.groups.reduce((count, group) => count + group.models.length, 0)} 个模型</span><Button variant="ghost" onClick={() => { useConfigStore.setState({ configSelection: { tab: "builtin:channels", channelId: channel.id }, isConfigOpen: true }); }}>配置</Button></div>)}
        <form className="grid gap-3" onSubmit={event => { event.preventDefault(); void run(addPrivate); }}>
            <label className="grid gap-1 text-sm">渠道名称<Input value={name} onChange={event => setName(event.target.value)} /></label>
            <label className="grid gap-1 text-sm">服务地址<Input required type="url" placeholder="https://api.example.com" value={baseUrl} onChange={event => setBaseUrl(event.target.value)} /></label>
            <label className="grid gap-1 text-sm">API Key<Input required type="password" autoComplete="off" value={apiKey} onChange={event => setApiKey(event.target.value)} /></label>
            <Button type="submit" disabled={busy}>保存私人渠道并拉取模型</Button>
        </form>
        </>}
    </section>;
}


const preferenceLabels: Record<SystemPreferenceKey, string> = {
    imageModel: "图片模型", videoModel: "视频模型", textModel: "文本模型", audioModel: "音频模型",
    quality: "图片质量", size: "图片比例", background: "图片背景", count: "图片数量", canvasImageCount: "画布图片数量",
    videoSize: "视频尺寸", videoSeconds: "视频时长", vquality: "视频质量", videoGenerateAudio: "视频生成音频", videoWatermark: "视频水印", videoMode: "视频模式",
    audioVoice: "音色", audioFormat: "音频格式", audioSpeed: "语速", audioInstructions: "音频指令", reasoningEffort: "推理强度",
};
function SystemPreferencesForm() {
    const { snapshot, overrides, preferencesReady } = useSystemChannelStore();
    if (!snapshot) return null;
    return <div className="space-y-3 border-t border-border pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">账号个人设置</h3>
            <Button variant="ghost" disabled={!preferencesReady} onClick={() => void resetSystemPreferences().catch(report)}>全部恢复系统默认</Button>
        </div>
        <p className="text-xs text-muted-foreground">仅在本机按账号保存，不含渠道密钥。未覆盖项自动跟随系统默认值；自动应用跳过私人渠道。点击使用系统渠道才主动切换模型。</p>
        <div className="grid gap-3 sm:grid-cols-2">
            {[...systemSelectionKeys, ...systemPreferenceKeys].map(field => {
                const value = overrides[field] ?? snapshot.data.defaults[field] ?? defaultConfig[field];
                const modelField = systemSelectionKeys.some(key => key === field);
                const options = modelField ? snapshot.data.models.filter(model => `${model.capability}Model` === field && snapshot.data.enabledModels.includes(model.name)) : [];
                const enumerated = field === "reasoningEffort" ? ["auto", "low", "medium", "high", "xhigh"] : field === "videoGenerateAudio" || field === "videoWatermark" ? ["true", "false"] : null;
                const overridden = Object.hasOwn(overrides, field);
                return <div key={field} className="space-y-1 text-sm">
                    <label className="grid gap-1">
                        <span>{preferenceLabels[field]} <span className="text-xs text-muted-foreground">{overridden ? "个人覆盖" : "跟随系统"}</span></span>
                        {modelField ? <select className="h-9 rounded-md border border-input bg-background px-2 text-foreground" disabled={!preferencesReady} value={String(value)} onChange={event => void updateSystemPreference(field, event.target.value).catch(report)}>
                            <option value="">不选择模型</option>
                            {value && !options.some(model => model.name === value) && <option value={String(value)}>{String(value)}（当前不可用）</option>}
                            {options.map(model => <option key={model.name} value={model.name}>{model.name}</option>)}
                        </select> : enumerated ? <select className="h-9 rounded-md border border-input bg-background px-2 text-foreground" disabled={!preferencesReady} value={String(value)} onChange={event => void updateSystemPreference(field, event.target.value).catch(report)}>
                            {enumerated.map(option => <option key={option} value={option}>{option}</option>)}
                        </select> : <Input disabled={!preferencesReady} value={String(value)} onChange={event => void updateSystemPreference(field, event.target.value).catch(report)} />}
                    </label>
                    {overridden && <Button variant="ghost" size="sm" onClick={() => void updateSystemPreference(field, undefined).catch(report)}>恢复系统默认</Button>}
                </div>;
            })}
        </div>
    </div>;
}
