import { useEffect, useId, useState } from "react";
import { Hand, ShieldAlert, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import type { AgentPermissionMode } from "@infinite-canvas/shared/agent-runtime";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@infinite-canvas/plugin-sdk/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { readAgentPermission, saveAgentPermission, useAgentRuns } from "@workbench/stores/use-agent-runs";

const options = {
    ask: { icon: Hand, label: "请求批准", detail: "执行需要授权的操作前询问我" },
    auto: { icon: ShieldCheck, label: "帮我批准", detail: "自动批准低风险操作，重要操作询问我" },
    full: { icon: ShieldAlert, label: "完全访问权限", detail: "允许执行所有可用操作，不再请求批准" },
};
const warning = "text-orange-700 dark:text-orange-400";

export function AgentPermissionField({ session, busy }: { session: string; busy: boolean }) {
    const id = useId();
    const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
    const [mode, setMode] = useState<AgentPermissionMode>();
    const [saving, setSaving] = useState(false);
    const [confirm, setConfirm] = useState(false);
    const run = useAgentRuns(state => state.runs[session]);
    const disabled = busy || !!run || saving;
    useEffect(() => {
        let active = true;
        void (run?.permission ?? readAgentPermission(session)).then(value => {
            if (active) setMode(value);
        }).catch(() => { if (active) toast.error("会话权限读取失败，请重新打开设置。"); });
        return () => { active = false; };
    }, [session, run]);
    async function save(value: AgentPermissionMode) {
        if (disabled) return;
        setSaving(true);
        try { setMode(await saveAgentPermission(session, value)); }
        catch { toast.error("权限未保存，请重试。"); }
        finally { setSaving(false); }
    }
    const popup = trigger?.closest<HTMLElement>(".agent-settings-card");
    const host = popup?.parentElement?.closest<HTMLElement>('dialog[open], [role="dialog"]');
    return <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-sm">权限控制</label>
        <Select disabled={disabled || !mode} value={mode ?? ""} onValueChange={value => {
            if (value === "full") setConfirm(true);
            else if (value === "ask" || value === "auto") void save(value);
        }}>
            <SelectTrigger ref={setTrigger} id={id} className={`agent-settings-field w-32 ${mode === "full" ? warning : ""}`}>
                <SelectValue placeholder="读取中…">{mode && options[mode].label}</SelectValue>
            </SelectTrigger>
            <SelectContent container={host ? popup : undefined} align="end" side="top" data-canvas-shortcuts-ignore
                className="workbench-dialog w-80 max-w-[calc(100vw-1rem)]">
                {Object.entries(options).map(([value, { icon: Icon, label, detail }]) => <SelectItem key={value} value={value} textValue={label} className={value === "full" ? warning : undefined}>
                    <Icon className="size-4" /><span className={value === "full" ? warning : undefined}>{label}
                        <span className="block whitespace-normal text-xs opacity-75">{detail}</span>
                    </span>
                </SelectItem>)}
            </SelectContent>
        </Select>
        <AlertDialog open={confirm} onOpenChange={setConfirm}>
            <AlertDialogContent container={host} className="workbench-dialog z-[1300]" data-canvas-shortcuts-ignore
                onCloseAutoFocus={event => { event.preventDefault(); trigger?.focus({ preventScroll: true }); }}>
                <AlertDialogHeader>
                    <AlertDialogTitle>允许此会话完全访问？</AlertDialogTitle>
                    <AlertDialogDescription>Agent 将无需再次请求批准，即可执行其可用的操作，包括修改或删除文件、访问网络、安装扩展、执行脚本以及调用可能产生费用的生成服务。请仅在信任当前模型和任务内容时开启。</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>取消</AlertDialogCancel>
                    <AlertDialogAction disabled={disabled} onClick={() => void save("full")}>允许完全访问</AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    </div>;
}
