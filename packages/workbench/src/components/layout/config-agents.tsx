import { useEffect, useState, type ReactNode } from "react";
import { Check, ChevronRight, Download, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@infinite-canvas/plugin-sdk/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import type { AgentEngineId } from "@infinite-canvas/shared/agent-runtime";
import { storage } from "@workbench/services/storage/runtime";
import { engines } from "@workbench/services/agent/runtime";
import { LocalAgentError, localRequest, streamAgent } from "@workbench/services/agent/local";
import { projectDirectories } from "@workbench/services/agent/directories";
import { codexOptions, installEngine, isInstalling, refreshEngine, setEngineOptions, useAgentEngine, useInstallProgress } from "@workbench/stores/use-agent-engine";
import { useConfigStore } from "@workbench/stores/use-config-store";
import { getSessionSignal } from "@workbench/features/llmroam/session-context";
import { useUserStore } from "@workbench/features/llmroam/session";
import { isSuperAdminRole } from "../../../../../shared/roles";
import { ConfigExternalAgent } from "./config-external-agent";

function Row({ label, children }: { label: string; children: ReactNode }) {
    return <div className="flex min-h-9 flex-wrap items-center justify-between gap-2"><span className="text-muted-foreground">{label}</span>{children}</div>;
}
function Choice({ label, value, options, change, placeholder }: { label: string; placeholder?: string; value?: string; options: string[][]; change(value: string): void }) {
    return <Row label={label}><Select value={value ?? ""} onValueChange={change} disabled={!options.length}>
        <SelectTrigger className="max-w-full sm:max-w-80" aria-label={label}><SelectValue placeholder={placeholder || "暂无可用选项"} /></SelectTrigger>
        <SelectContent>{options.map(([id, title]) => <SelectItem key={id} value={id}>{title}</SelectItem>)}</SelectContent>
    </Select></Row>;
}
function CredentialRows({ userId, group }: { userId: string; group?: string }) {
    const [request, setRequest] = useState<{ controller: AbortController; field: string }>();
    useEffect(() => () => request?.controller.abort(), [request, userId, group]);
    const show = async (field: "baseUrl" | "apiKey") => {
        if (!group || request) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, getSessionSignal()]);
        setRequest({ controller, field });
        try {
            await localRequest("show-credential", { field, group, userId }, signal);
        } catch (error) {
            if (!signal.aborted) toast.error(error instanceof LocalAgentError ? error.message : "无法查看渠道信息");
        } finally { setRequest(undefined); }
    };
    return <>
        {([["baseUrl", "API 地址"], ["apiKey", "API Key"]] as const).map(([field, label]) => <Row key={field} label={label}>
            <Button variant="link" size="sm" aria-label={`查看 ${label}`} disabled={!group} aria-disabled={!!request} onClick={() => void show(field)}>
                {request?.field === field ? "查看中…" : "隐藏"}
            </Button>
        </Row>)}
    </>;
}
const installLabels = {
    idle: "", download: "正在下载", extract: "正在解压", verify: "正在校验程序",
    initialize: "正在初始化", complete: "安装完成", failed: "安装失败",
};
const sizeMB = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;

function InstallButton() {
    const status = useAgentEngine(s => s.status);
    const preference = useAgentEngine(s => s.settings.source);
    const { open, stage, source, bytes, total, error } = useInstallProgress();
    const busy = isInstalling(stage);
    const complete = stage === "complete";
    const percent = total > 0 ? Math.min(100, Math.floor(bytes * 100 / total)) : undefined;
    const label = installLabels[stage];
    const setOpen = (open: boolean) => useInstallProgress.setState(open && complete ? { open, stage: "idle" } : { open });
    useEffect(() => () => useInstallProgress.setState({ open: false }), []);
    const start = async () => {
        await installEngine();
        const result = useInstallProgress.getState();
        if (result.open) return;
        if (result.stage === "complete") toast.success("Codex 安装完成");
        if (result.stage === "failed") toast.error("Codex 安装失败", { description: result.error });
    };
    if (!status) return null;
    return <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
            <Button size="sm" disabled={!status.supported} title={busy ? "查看安装进度" : undefined}>
                {busy ? <LoaderCircle className="motion-safe:animate-spin" /> : <Download />}
                {stage === "download" ? `下载中 ${percent === undefined ? sizeMB(bytes) : `${percent}%`}`
                    : busy ? label : status.installed ? "重新安装" : "下载安装"}
            </Button>
        </DialogTrigger>
        <DialogContent data-canvas-shortcuts-ignore className="max-h-[90vh] gap-5 overflow-y-auto text-sm sm:max-w-md [-webkit-app-region:no-drag]">
            <DialogHeader>
                <DialogTitle>安装 Codex CLI</DialogTitle>
                <DialogDescription>{status.version} · {status.platform}</DialogDescription>
            </DialogHeader>
            {busy || complete ? <Row label="下载来源">{source === "official" ? "官方源" : "项目 CDN"}</Row>
                : <Choice label="下载来源" value={preference} options={[["cdn", "项目 CDN"], ["official", "官方源"]]}
                    change={value => void setEngineOptions({ source: value as "cdn" | "official" }).catch(e => toast.error(e.message))} />}
            {(busy || complete) && <div className="space-y-2 tabular-nums">
                <div className="flex items-center justify-between">
                    <span role="status" className="flex items-center gap-2">
                        {complete ? <Check className="size-4" /> : <LoaderCircle className="size-4 motion-safe:animate-spin" />}{label}
                    </span>
                    {stage === "download" && (percent === undefined ? <span className="text-xs text-muted-foreground">总大小未知</span> : <span>{percent}%</span>)}
                </div>
                {stage === "download" && <>
                    <div role="progressbar" aria-label="下载进度" aria-valuenow={percent} className="h-2 overflow-hidden rounded-full bg-muted">
                        <div className={`h-full rounded-full bg-primary ${percent === undefined ? "mx-auto w-1/3 motion-safe:animate-pulse" : "motion-safe:transition-[width]"}`}
                            style={percent === undefined ? undefined : { width: `${percent}%` }} />
                    </div>
                    <p className="text-xs text-muted-foreground">已下载 {sizeMB(bytes)}{percent !== undefined && ` / ${sizeMB(total)}`}</p>
                </>}
            </div>}
            {stage === "failed" && <p role="alert" className="wrap-anywhere text-destructive">{label}：{error}</p>}
            <DialogFooter>
                <DialogClose asChild><Button variant="outline">{busy ? "后台下载" : "关闭"}</Button></DialogClose>
                {!busy && !complete && <Button onClick={() => void start()}><Download />{stage === "failed" ? "重试下载" : "开始下载"}</Button>}
            </DialogFooter>
        </DialogContent>
    </Dialog>;
}
export function ConfigAgents() {
    const [tab, setTab] = useState<string>(() => useConfigStore.getState().configSelection.agentTab ?? "agent");
    const [testing, setTesting] = useState(false);
    const state = useAgentEngine();
    const { settings, status, error } = state;
    const channels = useConfigStore(s => s.config.channels);
    const adminId = useUserStore(s => isSuperAdminRole(s.user?.role) ? s.user?.id : undefined);
    const { groups, selected, binding, unavailable, loginIssue, modelIssue } = codexOptions(state, channels);
    const login = state.login?.groupId === binding.groupId ? state.login.success : undefined;
    const ready = !unavailable && !loginIssue && !modelIssue && login === true;
    const loginStatus = unavailable || loginIssue || (login === true ? "登录成功" : login === false ? "登录失败" : error ? "状态未知" : "登录中…");
    useEffect(() => { void refreshEngine(); }, []);
    const change = (patch: Parameters<typeof setEngineOptions>[0]) => {
        void setEngineOptions(patch).then(() => {
            if (patch.group || "model" in patch) return refreshEngine();
        }).catch(e => toast.error(e.message));
    };
    const channelChoice = <Choice label="渠道" value={selected?.id} options={groups.map(g => [g.id, g.label])} change={group => change({ group, model: undefined })} />;
    const models = (selected?.models ?? []).map(model => [model, model]);
    const cloudDefault = selected?.id === "cloud" && status?.cloud?.model;
    if (cloudDefault && selected?.models.includes(cloudDefault)) models.unshift(["@default", `跟随云端默认模型 ${cloudDefault}`]);
    const test = async () => {
        setTesting(true);
        try {
            let text = "";
            await streamAgent("run", { mode: "test", binding, input: [{ type: "text", text: "仅回答 OK，不执行任何操作。" }] }, event => {
                if (event.type === "text-delta") text += event.text;
            });
            if (!text.trim()) throw Error("模型没有返回文本");
            toast.success("Codex 已收到模型回复");
        } catch (error) { toast.error((error as Error).message); }
        finally { setTesting(false); }
    };
    const folder = async (action: "fallback" | "parent") => {
        const selected = await window.canvasDesktop?.selectFolder();
        if (selected) { await projectDirectories.open(action, undefined, selected); await refreshEngine(); }
    };
    return <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 text-sm sm:p-6 lg:px-8">
        <Tabs value={tab} onValueChange={setTab} className="gap-6">
            <TabsList variant="line" className="w-full justify-start gap-2 border-b sm:gap-6">
                <TabsTrigger className="flex-none" value="agent">Agent 设置</TabsTrigger>
                <TabsTrigger className="flex-none" value="codex">Codex 配置</TabsTrigger>
                <TabsTrigger className="flex-none" value="mcp">外部 MCP 连接</TabsTrigger>
            </TabsList>
            <TabsContent value="agent" className="space-y-3">
                <h3 className="font-medium">默认 Agent</h3>
                {(Object.keys(engines) as AgentEngineId[]).map(id => {
                    const engine = engines[id];
                    const active = settings.engine === id;
                    const availability = engine.availability?.({ unavailable, installed: status?.installed });
                    return <div key={id} className={`flex flex-wrap items-center gap-2 rounded-xl border p-4 ${active ? "border-foreground/40 bg-muted/30" : ""}`}>
                        <button type="button" aria-pressed={active} disabled={!!availability?.message} onClick={() => change({ engine: id, pending: false })} className="flex flex-1 items-start gap-3 rounded text-left outline-offset-4 enabled:cursor-pointer">
                            <span className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border ${active ? "bg-primary text-primary-foreground" : "border-muted-foreground"}`}>{active && <Check className="size-3" />}</span>
                            <span><strong>{engine.name}</strong>{active && <span className="ml-3 text-xs text-muted-foreground">当前使用</span>}
                                <span className="mt-1 block text-xs text-muted-foreground">{engine.description}</span>
                                {availability?.message && <span role="status" className="mt-2 block text-xs">{availability.message}</span>}
                            </span>
                        </button>
                        {engine.config && <Button size="sm" variant="ghost" onClick={() => setTab(engine.config!)}>{availability?.action ?? engine.name}<ChevronRight /></Button>}
                    </div>;
                })}
                <p className="text-xs text-muted-foreground">切换仅影响新对话，已有对话继续使用原引擎。</p>
            </TabsContent>
            <TabsContent value="codex" className="space-y-6 divide-y [&>section]:space-y-2 [&>section]:pb-5 [&_h3]:mb-3 [&_h3]:font-semibold">
                {storage.kind !== "server" || !status ? <p role="status">{error || unavailable}</p> : <>
                    <section><h3>Codex CLI</h3>
                        <Row label="安装状态">{status.installed ? "已安装" : "未安装"}</Row>
                        <Row label="当前版本">{status.installed ? status.version : "—"}</Row>
                        <Row label="指定版本">{status.version} · {status.platform}</Row>
                        <div className="flex justify-end"><InstallButton /></div>
                    </section>
                    <section><h3>模型配置</h3>
                        {adminId && window.canvasDesktop ? <>
                            {channelChoice}
                            <CredentialRows userId={adminId} group={selected?.id} />
                        </> : !window.canvasDesktop && (groups.length > 1 || !selected && groups.length > 0) && channelChoice}
                        <Choice label="模型" placeholder={modelIssue} value={modelIssue ? "" : settings.model || (selected?.id === "cloud" && binding.model === cloudDefault ? "@default" : binding.model)}
                            options={models}
                            change={model => change({ model })} />
                        <Choice label="思考强度" value={settings.effort} options={[["auto", "自动"], ["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "超高"]]} change={effort => change({ effort })} />
                        <Row label="测试会发送真实请求并产生模型用量"><Button size="sm" variant="outline" disabled={!ready || testing} onClick={test}>{testing ? "测试中…" : "测试连接"}</Button></Row>
                    </section>
                    <section><h3>工作目录</h3>{(["fallback", "parent"] as const).map(key => <div className="pb-2" key={key}>
                        <Row label={key === "fallback" ? "默认工作目录" : "项目默认存放位置"}><div>
                            <Button variant="ghost" size="xs" onClick={() => void projectDirectories.open(key)}>打开目录</Button>
                            {window.canvasDesktop && <Button variant="outline" size="xs" onClick={() => void folder(key)}>更改</Button>}
                        </div></Row><p className="break-all text-xs">{status[key]}</p></div>)}
                        <p className="text-xs text-muted-foreground">修改存放位置仅影响之后自动创建的项目。</p>
                    </section>
                    <section><h3>运行信息</h3>
                        <Row label="登录状态"><span role="status">{loginStatus}</span></Row>
                        <Row label="运行状态">{testing || status.running ? "运行中" : "待命"}</Row>
                        {error && <p role="alert" className="break-all text-destructive">{error}</p>}
                        <Button variant="outline" size="sm" onClick={refreshEngine}>刷新状态</Button>
                    </section>
                </>}
            </TabsContent>
            <TabsContent value="mcp"><ConfigExternalAgent /></TabsContent>
        </Tabs>
    </div>;
}
