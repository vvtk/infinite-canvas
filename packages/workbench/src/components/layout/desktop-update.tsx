import { useEffect, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { APP_VERSION } from "@workbench/constant/env";

const titles = {
    idle: "检测更新", checking: "正在检测更新…", current: "已是最新版本", available: "发现新版本", error: "更新检查失败",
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
    error?: string;
};
const systems: Record<string, string> = { "win32-x64": "Windows x64", "darwin-arm64": "macOS · Apple 芯片", "darwin-x64": "macOS · Intel" };
const mb = (value: number) => `${(value / 1_000_000).toFixed(1)} MB`;

export function DesktopUpdate({ returnFocus }: { returnFocus: () => void }) {
    const { update, onUpdate } = window.canvasDesktop!;
    const [state, setState] = useState<UpdateState>();
    useEffect(() => onUpdate(setState), [onUpdate]);
    if (!state) return null;
    const { status, version, size, publishedAt, changelog } = state;
    const close = () => update("close");
    return <Dialog open={state.open} onOpenChange={open => { if (!open) close(); }}>
        <DialogContent data-canvas-shortcuts-ignore className="gap-5 sm:max-w-md [-webkit-app-region:no-drag]"
            onCloseAutoFocus={event => { event.preventDefault(); returnFocus(); }}>
            <DialogHeader>
                <DialogTitle aria-live="polite">{titles[status]}</DialogTitle>
                <DialogDescription>当前版本 {APP_VERSION}</DialogDescription>
            </DialogHeader>
            {version && <div className="flex items-center justify-between gap-2 text-sm">
                <strong className="font-medium">无限画布 {version}</strong>
                <span className="text-muted-foreground">{systems[state.platform]} · {mb(size!)}</span>
            </div>}
            {status === "available" && <section className="space-y-3 text-sm">
                <div className="flex justify-between text-muted-foreground"><span>更新内容</span>{publishedAt && <time>{new Date(publishedAt).toLocaleDateString()}</time>}</div>
                <ul className="max-h-[40vh] space-y-2 overflow-auto">
                    {changelog?.map(({ type, content }, index) => <li key={index} className="flex items-baseline gap-2 leading-relaxed">
                        <span className="shrink-0 text-xs text-muted-foreground">{type}</span><span>{content}</span>
                    </li>)}
                </ul>
            </section>}
            {state.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
            <DialogFooter>
                {status === "available" && <Button className="mr-auto" variant="ghost" onClick={() => update("skip")}>跳过此版本</Button>}
                <Button variant="outline" onClick={close}>{status === "available" ? "稍后提醒" : "关闭"}</Button>
                {status === "error" && <Button onClick={() => update("check")}>重新检测</Button>}
            </DialogFooter>
        </DialogContent>
    </Dialog>;
}
