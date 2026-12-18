import { useImperativeHandle, useState, type Ref } from "react";
import { Check, ChevronDown, Folder, FolderInput, Plus, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import type { ProjectMemberKey } from "@infinite-canvas/shared/creative-project";
import { assignProject, ownerOf, useCreativeProjects, useProjectRuns } from "@workbench/stores/use-creative-project-store";
import { ProjectDialog } from "./creative-projects";

type PickerProps = {
    chooseRef?: Ref<(id: string) => void>;
    member?: ProjectMemberKey;
    draft?: string;
    onChange?: (id: string) => void;
    disabled?: boolean;
    compact?: boolean;
};
export function ProjectPicker({ chooseRef, member, draft, onChange, disabled, compact }: PickerProps) {
    const state = useCreativeProjects();
    const running = useProjectRuns(s => Boolean(member && s[member]));
    const id = member ? ownerOf(member, state)?.id : draft;
    const selected = state.projects.find(p => p.id === id);
    const [open, setOpen] = useState(false);
    const [create, setCreate] = useState(false);
    const [query, setQuery] = useState("");
    const [target, setTarget] = useState<string>();
    const [busy, setBusy] = useState(false);
    const projects = state.projects.filter(p => !p.archived && p.name.toLowerCase().includes(query.trim().toLowerCase()));
    const label = selected?.name || "选择项目";
    const choose = (next: string) => {
        setOpen(false);
        if ((id || "") === next || disabled) return;
        if (member) setTarget(next);
        else onChange?.(next);
    };
    useImperativeHandle(chooseRef, () => choose);
    const row = "flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent aria-pressed:bg-muted [&_svg]:size-4 [&_svg]:shrink-0";
    const canvas = member?.startsWith("canvas:");
    return <>
        <Popover open={open} onOpenChange={value => { if (value) setQuery(""); setOpen(value); }}>
            <PopoverTrigger asChild>
                <Button type="button" size={compact ? "icon-xs" : "sm"} variant="ghost" disabled={disabled || running || !state.ready || busy} title={label} aria-label={`选择项目：${label}`} className="group shrink-0 font-normal">
                    {compact ? <FolderInput /> : <><Folder /><span className="max-w-20 truncate sm:max-w-36">{label}</span><ChevronDown className="opacity-60 group-data-[state=open]:rotate-180" /></>}
                </Button>
            </PopoverTrigger>
            <PopoverContent align="start" side="top" collisionPadding={12} className="flex max-h-[var(--radix-popover-content-available-height)] w-[min(26rem,calc(100vw-24px))] flex-col rounded-2xl p-1.5" onKeyDown={e => {
                if (e.nativeEvent.isComposing || !["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) return;
                const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
                const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                if (e.key === "Enter" && index >= 0) return;
                e.preventDefault();
                if (e.key === "Enter") buttons[0]?.click();
                else buttons[index < 0 ? (e.key === "ArrowDown" ? 0 : buttons.length - 1) : (index + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
            }}>
                <div className="mb-1 flex shrink-0 items-center gap-2 border-b px-3 py-1"><Search className="size-4 text-muted-foreground" /><Input autoFocus placeholder="搜索项目" aria-label="搜索项目" className="border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent" value={query} onChange={e => setQuery(e.target.value)} /></div>
                <div className="thin-scrollbar max-h-[40dvh] min-h-0 overflow-y-auto overscroll-contain">
                    {projects.map(p => <button type="button" className={row} aria-pressed={p.id === id} key={p.id} onClick={() => choose(p.id)}><Folder /><span className="flex-1 truncate" title={p.name}>{p.name}</span>{p.id === id && <Check />}</button>)}
                    {!projects.length && <p className="p-3 text-sm text-muted-foreground">未找到项目</p>}
                </div>
                <div className="mt-1 shrink-0 border-t pt-1">
                    <button type="button" className={row} onClick={() => { setOpen(false); setCreate(true); }}><Plus />新建项目</button>
                    <button type="button" className={row} onClick={() => choose("")}><X />不在项目中工作{!id && <Check className="ml-auto" />}</button>
                </div>
            </PopoverContent>
        </Popover>
        {create && <ProjectDialog initialName={query.trim()} close={() => setCreate(false)} created={choose} />}
        {target !== undefined && member && <Dialog open onOpenChange={value => { if (!value && !busy) setTarget(undefined); }}><DialogContent>
            <DialogHeader><DialogTitle>{canvas ? "移动画布" : "移动对话"}</DialogTitle>
                <DialogDescription>从「{selected?.name || "未分组"}」移动到「{state.projects.find(p => p.id === target)?.name || "未分组"}」？{canvas ? "画布和内部会话" : "全部对话历史和生成记录"}将一起移动。后续使用新归属的记忆，原项目的记忆和资产文件夹保持不变。</DialogDescription>
            </DialogHeader>
            <DialogFooter><Button disabled={busy} variant="ghost" onClick={() => setTarget(undefined)}>取消</Button><Button disabled={busy || disabled || running} onClick={async () => {
                setBusy(true);
                try {
                    await assignProject(member, target);
                    onChange?.(target);
                    setTarget(undefined);
                    toast.success("已更新项目归属");
                } catch { toast.error("移动失败，请检查项目状态后重试"); }
                finally { setBusy(false); }
            }}>确认移动</Button></DialogFooter>
        </DialogContent></Dialog>}
    </>;
}
