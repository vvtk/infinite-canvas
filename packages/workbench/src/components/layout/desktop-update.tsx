import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { APP_VERSION } from "@workbench/constant/env";

const titles = {
    downloading: "正在下载更新", verifying: "正在校验安装包…", ready: "更新已准备就绪", failed: "下载未完成",
    unpublished: "暂未发布桌面安装包", idle: "检测更新", checking: "正在检测更新…", current: "已是最新版本", available: "发现新版本", error: "更新检查失败",
};
export type UpdateState = {
    status: keyof typeof titles;
    open: boolean;
    packaged: boolean;
    platform: string;
    version?: string;
    publishedAt?: string;
    changelog?: { type: string; content: string }[];
    size?: number;
    signed?: boolean;
    windowsInstaller?: boolean;
    required?: boolean;
    installOnExit?: boolean;
    error?: string;
    received?: number;
    speed?: number;
    waiting?: boolean;
    reset?: boolean;
    site?: string;
};
const systems: Record<string, string> = { "win32-x64": "Windows x64", "darwin-arm64": "macOS · Apple 芯片", "darwin-x64": "macOS · Intel" };
const mb = (value: number) => `${(value / 1_000_000).toFixed(1)} MB`;

function estimate(bytes: number, speed: number) {
    const seconds = Math.ceil(bytes / speed);
    const minutes = Math.floor(seconds / 60);
    const duration = minutes >= 60 ? `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分` : minutes ? `${minutes} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
    const time = new Date(Date.now() + seconds * 1000).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    return <>预计剩余 {duration}<span>{time} 完成</span></>;
}

export function DesktopUpdate({ returnFocus }: { returnFocus: () => void }) {
    const { update, onUpdate } = window.canvasDesktop!;
    const [state, setState] = useState<UpdateState>();
    useEffect(() => onUpdate(setState), [onUpdate]);
    if (!state) return null;
    const { status, version, size, publishedAt, changelog } = state;
    const close = () => update("close");
    const { received = 0, speed = 0, waiting, site } = state;
    const downloading = status === "downloading";
    const autoInstall = status === "ready" && state.installOnExit;
    const installLabel = state.windowsInstaller ? "重启并更新" : state.signed ? "立即安装" : "退出并查看安装包";
    const percent = downloading ? Math.floor(received * 100 / (size || 1)) : 100;
    const progress = downloading || status === "verifying" || status === "ready";
    return <>
    {!state.open && (progress || status === "failed") && <button type="button" onClick={() => update("check")}
        className="ml-auto mr-2 flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs tabular-nums hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring [-webkit-app-region:no-drag]"
        title="查看更新进度"><Download className="size-3.5" />{downloading ? `${percent}%` : autoInstall ? "退出时自动更新" : titles[status]}</button>}
    <Dialog open={state.open} onOpenChange={open => { if (!open) close(); }}>
        <DialogContent data-canvas-shortcuts-ignore className="max-h-[90vh] gap-5 overflow-y-auto sm:max-w-md [-webkit-app-region:no-drag]"
            onCloseAutoFocus={event => { event.preventDefault(); returnFocus(); }}>
            <DialogHeader>
                <DialogTitle aria-live="polite">{titles[status]}</DialogTitle>
                <DialogDescription>当前版本 {APP_VERSION}</DialogDescription>
            </DialogHeader>
            {version && <div className="flex items-center justify-between gap-2 text-sm">
                <strong className="font-medium">无限画布 {version}</strong>
                <span className="text-muted-foreground">{systems[state.platform]} · {mb(size!)}</span>
            </div>}
            {(status === "available" || (state.windowsInstaller && status === "ready")) && <section className="space-y-3 text-sm">
                <div className="flex justify-between text-muted-foreground"><span>更新内容</span>{publishedAt && <time>{new Date(publishedAt).toLocaleDateString()}</time>}</div>
                <ul className="max-h-[40vh] space-y-2 overflow-auto">
                    {changelog?.map(({ type, content }, index) => <li key={index} className="flex items-baseline gap-2 leading-relaxed">
                        <span className="shrink-0 text-xs text-muted-foreground">{type}</span><span>{content}</span>
                    </li>)}
                </ul>
            </section>}
            {progress && <div className="space-y-3 text-sm tabular-nums">
                <div className="flex items-center gap-3">
                    <div role="progressbar" aria-label="下载进度" aria-valuenow={percent} className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${percent}%` }} />
                    </div>
                    <span className="text-right font-medium">{percent}%</span>
                </div>
                {downloading && <>
                    <div className="flex justify-between"><span>{mb(received)} / {mb(size!)}</span>
                        {speed > 0 && <span>{speed >= 1000000 ? mb(speed) : `${(speed / 1000).toFixed(1)} KB`}/s</span>}</div>
                    <div className="flex justify-between text-muted-foreground">{waiting ? "等待网络恢复…" : speed ? estimate(size! - received, speed) : "正在估算…"}</div>
                    <div className="flex justify-between text-muted-foreground">下载线路<span>{site ?? "正在连接…"}</span></div>
                    {state.reset && <p className="text-muted-foreground">无法续传，已从头下载。</p>}
                </>}
            </div>}
            {status === "ready" && <div className="space-y-2 text-sm leading-relaxed">
                <p>{autoInstall ? "安装包已通过校验。正常退出工作台时会自动安装，隐藏到托盘可继续工作。" : "安装包已通过完整性校验。安装更新需要关闭当前工作台。"}</p>
                {state.windowsInstaller ? <div className="flex items-center justify-between gap-2 text-muted-foreground">
                    <span>{!state.signed && "安装包未使用系统代码签名，Windows 可能提示确认。"}</span>
                    <Button variant="link" size="sm" onClick={() => update("show")}>查看安装包</Button>
                </div> : !state.signed ? <p className="text-muted-foreground">此安装包没有系统代码签名。退出后请在文件夹中手动打开，系统可能显示安全提示。</p> :
                    state.platform.startsWith("darwin") && <p className="text-muted-foreground">打开磁盘映像后，将无限画布拖到「应用程序」文件夹并替换原版本。</p>}
            </div>}
            {state.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
            <DialogFooter>
                {!state.required && (status === "available" || autoInstall) && <Button className="mr-auto" variant="ghost" onClick={() => update("skip")}>跳过此版本</Button>}
                <Button variant="outline" onClick={close}>{downloading || status === "verifying" ? "后台下载" : status === "available" ? "稍后提醒" : autoInstall ? "退出时安装" : status === "ready" ? "稍后安装" : "关闭"}</Button>
                {downloading && <Button variant="ghost" onClick={() => update("cancel")}>取消下载</Button>}
                {state.packaged && (status === "available" || status === "failed") && <Button onClick={() => update("download")}><Download />{status === "failed" ? "重试下载" : "立即下载"}</Button>}
                {status === "ready" && state.packaged && <Button onClick={() => update("install")}>{installLabel}</Button>}
                {status === "failed" && <Button variant="ghost" onClick={() => update("recheck")}>重新检测</Button>}
                {status === "error" && <Button onClick={() => update("check")}>重新检测</Button>}
            </DialogFooter>
        </DialogContent>
    </Dialog>
    </>;
}
