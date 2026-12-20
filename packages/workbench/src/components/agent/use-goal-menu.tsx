import { useRef, useState } from "react";
import { toast } from "sonner";
import type { AgentCommandControls, CanvasTheme } from "@infinite-canvas/plugin-sdk";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { storage } from "@workbench/services/storage/runtime";
import { goalLabels } from "@workbench/services/agent/runtime";
import { agentRun, stopAgentRun, useAgentRuns } from "@workbench/stores/use-agent-runs";

export function useGoalMenu(key: string, control?: AgentCommandControls["codexMode"], theme?: CanvasTheme) {
    const trigger = useRef<HTMLButtonElement>(null);
    const run = useAgentRuns(s => s.runs[key]);
    const live = useAgentRuns(s => s.live[key]?.goal);
    const [menu, setMenu] = useState<{ key: string; confirm?: boolean }>();
    const [ending, setEnding] = useState(false);
    if (storage.kind !== "server" || run?.delegated) return {};
    const goal = live ?? control?.interaction;
    if (goal?.mode !== "goal" || !goal.goal) return { codexMode: control };
    const openGoal = () => setMenu({ key });
    const status = goal.status === "active" && !live ? "interrupted" : goal.status ?? "interrupted";
    const label = goal.editingGoal ? "修改目标中" : goalLabels[status];
    const action = (title: string, handler: () => void) => <button type="button" disabled={ending}
        className="block w-full rounded px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent" onClick={() => {
            setMenu(undefined);
            if (agentRun(key) === run) handler();
        }}>{title}</button>;
    const pause = () => run ? void stopAgentRun(run) : control?.choose({ ...goal, status: "paused" });
    const end = async () => {
        setEnding(true);
        try { await control?.endGoal?.(); }
        catch { toast.error("未确认目标已结束，请重新核对原生目标。"); }
        finally { setEnding(false); }
    };
    const goalLine = <Popover open={menu?.key === key} onOpenChange={open => setMenu(open ? { key } : undefined)}>
        <PopoverTrigger asChild><button ref={trigger} type="button" className="block max-w-full truncate px-1 py-1 text-xs text-muted-foreground hover:underline"
            style={{ color: theme?.node.muted }} title={goal.goal}>{label} · 查看目标</button></PopoverTrigger>
        <PopoverContent container={trigger.current?.closest<HTMLElement>("dialog[open]")} side="top" align="start" className="max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-24px)] overflow-y-auto p-2 text-sm"
            style={{ color: theme?.node.text, background: theme?.node.panel, borderColor: theme?.node.stroke }}
            onKeyDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
            <p className="px-2 py-1 text-xs text-muted-foreground">{label}{goal.execution === "single" && " · 单轮执行"}</p>
            <p className="thin-scrollbar max-h-48 overflow-auto whitespace-pre-wrap break-words px-2 py-1.5">{goal.goal}</p>
            {menu?.confirm ? <>
                <p className="p-2">结束当前目标？聊天记录将保留。</p>
                {action("确认结束", () => void end())}{action("取消", openGoal)}
            </> : <>
                {run?.pauseGoal && action("暂停目标", pause)}
                {!run && control && (goal.editingGoal ? action("取消修改", () => control.choose({ ...goal, editingGoal: undefined })) : <>
                    {status === "waiting" && action("暂停目标", pause)}
                    {status !== "complete" && control.resumeGoal && action("继续目标", control.resumeGoal)}
                    {action("修改目标", () => control.choose({ ...goal, editingGoal: true }))}
                </>)}
                {!run && control?.endGoal && action("结束目标", () => setMenu({ key, confirm: true }))}
            </>}
        </PopoverContent>
    </Popover>;
    return { codexMode: control && { ...control, interaction: goal, openGoal }, goalLine };
}
