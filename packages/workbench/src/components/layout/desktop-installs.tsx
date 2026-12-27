import { Package } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { installing, installSummary, type InstallTask } from "@infinite-canvas/shared/install-progress";
import { useInstallStore } from "@workbench/stores/use-install-store";
import { mb, ProgressBar, ProgressButton } from "./desktop-progress";

function InstallRow({ task }: { task: InstallTask }) {
    const busy = installing(task) && task.status !== "pending";
    return <li className="space-y-2">
        <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{task.name}{task.action === "update" && " · 更新"}</span>
            {!busy && <span className={`shrink-0 ${task.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>{task.stage}</span>}
        </div>
        {busy && <>
            <ProgressBar label={`${task.name} 安装进度`} percent={task.progress} />
            <div className="flex flex-wrap justify-between gap-x-3 text-muted-foreground">
                <span>{task.stage}</span>
                {task.total != null && <span>{mb(task.received ?? 0)} / {mb(task.total)}</span>}
            </div>
        </>}
        {task.error && <p role="alert" className="text-destructive">{task.error}</p>}
    </li>;
}

export function DesktopInstalls({ returnFocus }: { returnFocus: () => void }) {
    const { tasks, open, setOpen } = useInstallStore();
    const { active, completed, failed, progress } = installSummary(tasks);
    const busy = active.length > 0;
    const current = active.find(t => t.status !== "pending");
    const label = !busy ? "安装未完成" : current?.status === "verifying" ? "正在校验…" : progress == null ? "安装中…" : `${progress}%`;
    const title = busy ? "安装进度" : failed ? "安装未完成" : completed === tasks.length ? "安装完成" : "安装已结束";
    return <>
        {!open && (busy || failed > 0) && <ProgressButton icon={Package} title="查看安装进度" label={label} onClick={() => setOpen(true)} />}
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent data-canvas-shortcuts-ignore className="flex max-h-[90vh] flex-col gap-5 sm:max-w-md [-webkit-app-region:no-drag]"
                onCloseAutoFocus={event => {
                    event.preventDefault();
                    const target = document.querySelector<HTMLElement>('[data-plugin-installs]')
                        ?? document.querySelector<HTMLElement>('[data-plugin-tabs] [aria-selected="true"]')
                        ?? document.querySelector<HTMLElement>('button[title="查看安装进度"]');
                    if (target) target.focus({ preventScroll: true }); else returnFocus();
                }}>
                <DialogHeader>
                    <DialogTitle aria-live="polite">{title}</DialogTitle>
                    <DialogDescription className={tasks.length === 1 ? "sr-only" : undefined}>
                        已完成 {completed} 项，{failed > 0 && `失败 ${failed} 项，`}共 {tasks.length} 项
                    </DialogDescription>
                </DialogHeader>
                {busy && tasks.length > 1 && <div className="text-sm tabular-nums"><ProgressBar label="总安装进度" percent={progress} /></div>}
                <ul className="min-h-0 space-y-4 overflow-y-auto overscroll-contain text-sm tabular-nums">
                    {tasks.map(task => <InstallRow key={task.id} task={task} />)}
                </ul>
                <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>{busy ? "后台安装" : "关闭"}</Button></DialogFooter>
            </DialogContent>
        </Dialog>
    </>;
}
