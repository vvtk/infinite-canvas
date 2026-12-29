import { createSketchupModel, sketchupAction, useSketchupConnections } from "@workbench/services/create/sketchup";
import { Box, FilePlus2, FolderOpen, FolderSearch, LoaderCircle, PencilRuler, Save, Unplug } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { formatBytes } from "@workbench/lib/image-utils";
import type { NativeMcpState } from "@infinite-canvas/shared/agent-runtime";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@infinite-canvas/plugin-sdk/ui/tooltip";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { createDrawing, drawingAction, useCadConnections } from "@workbench/services/create/autocad";
import { choosePendingFile } from "@workbench/services/create/native-file";
import { useThreads, type CreateAgentThread } from "@workbench/services/create/agent-logs";
import { LocalAgentError } from "@workbench/services/agent/local";
import { createKey, useAgentRuns } from "@workbench/stores/use-agent-runs";

export function useDrawingAction() {
    const current = useRef<AbortController | undefined>(undefined);
    const [busy, setBusy] = useState(false);
    useEffect(() => () => current.current?.abort(), []);
    async function perform(task: (signal: AbortSignal) => Promise<void>) {
        if (current.current) return;
        const { signal } = current.current = new AbortController();
        setBusy(true);
        try { await task(signal); }
        catch (error) {
            if (!signal.aborted) toast.error(error instanceof LocalAgentError ? error.message : "文件操作未完成，请检查本机服务与工作目录");
        } finally { current.current = undefined; setBusy(false); }
    }
    return { busy, perform, cancel: () => current.current?.abort() };
}

const mcpLabels = { stopped: "MCP 未启动", missing: "MCP 未安装", connecting: "MCP 正在连接", running: "MCP 运行中", error: "MCP 连接异常" };

export function NativeFilePicker({ action, sketchup, session, project, model, disabled, onOpen }: {
    action: ReturnType<typeof useDrawingAction>;
    sketchup: boolean; session?: string; project?: string; model?: string; disabled: boolean; onOpen: (id: string) => void;
}) {
    const file = useThreads(s => s.threads.find(t => t.id === session)?.[sketchup ? "sketchup" : "cad"]);
    const app = sketchup ? "SketchUp" : "AutoCAD";
    const Icon = sketchup ? Box : PencilRuler;
    const [mcp, setMcp] = useState<NativeMcpState>("stopped");
    useEffect(() => window.canvasDesktop?.onNativeMcp(state => setMcp(sketchup ? state.sketchup : state.cad)), [sketchup]);
    const label = `${app} ${mcpLabels[mcp]}`;
    const dot = <span aria-hidden className={`size-2 shrink-0 rounded-full ${mcp === "running" ? "bg-emerald-500" : mcp === "connecting" ? "bg-amber-500" : mcp === "error" ? "bg-red-500" : "bg-muted-foreground/50"}`} />;
    const unfinished = useRef<{ scope: string; id: ReturnType<Crypto["randomUUID"]> } | undefined>(undefined);
    const [progress, setProgress] = useState("");
    const modelStatus = useSketchupConnections(s => sketchup && session && s[session]);
    const drawingStatus = useCadConnections(s => !sketchup && session && s[session]);
    const connection = modelStatus || drawingStatus;
    const online = connection === "已连接" || connection === "已恢复，继续执行";
    const status = useAgentRuns(s => session && s.runs[createKey(session)] && s.statuses[createKey(session)]);
    const { busy, perform, cancel } = action;
    const choose = (blank: boolean) => perform(async signal => {
        setProgress("");
        const thread = useThreads.getState().threads.find(t => t.id === session);
        if (thread?.pendingFile) return choosePendingFile(thread, blank, signal);
        const scope = JSON.stringify([app, session, project, file?.origin, blank]);
        if (window.canvasDesktop?.platform === "darwin" && unfinished.current?.scope !== scope) {
            unfinished.current = { scope, id: crypto.randomUUID() };
        }
        const create = sketchup ? createSketchupModel : createDrawing;
        const id = await create(blank, project, file?.origin, signal, model, setProgress, unfinished.current?.id);
        unfinished.current = undefined;
        if (id && !signal.aborted) onOpen(id);
    });
    const reconnect = () => perform(async signal => {
        setProgress("");
        const result = await (sketchup ? sketchupAction : drawingAction)(session!, file!.id, "resume", signal);
        if (result.note) toast.warning(result.note);
    });
    return <Popover>
        <TooltipProvider>
            <Tooltip>
                <TooltipTrigger asChild>
                    <PopoverTrigger asChild>
                        <Button type="button" size="icon-sm" variant="ghost" className="rounded-full" aria-label={`${label}，文件操作`}>{dot}</Button>
                    </PopoverTrigger>
                </TooltipTrigger>
                <TooltipContent sideOffset={4}>{label}</TooltipContent>
            </Tooltip>
        </TooltipProvider>
        <PopoverContent align="end" collisionPadding={12} aria-label={`${app} 文件操作`}
            className="thin-scrollbar max-h-[var(--radix-popover-content-available-height)] w-[min(272px,calc(100vw-24px))] overflow-y-auto rounded-xl p-1.5 text-sm"
            onKeyDown={e => e.stopPropagation()}>
            <div className="mb-1 space-y-2 border-b px-2.5 py-2.5">
                <div role="status" className="flex items-center gap-2 font-medium">{dot}{label}</div>
                {!file && <p role="status" className="text-xs text-muted-foreground">{connection || "操作时自动识别文件并连接"}</p>}
                {file && <div className="space-y-1">
                    <p className="flex items-center gap-2"><Icon className="size-4 shrink-0" /><span className="truncate" title={file.name}>{file.name}</span></p>
                    <p className="text-xs text-muted-foreground">工作副本 · {online ? status || connection : connection || status || "按需自动连接"}</p>
                </div>}
            </div>
            {busy ? <div className="flex items-center gap-2 pl-2.5">
                <LoaderCircle className="size-4 shrink-0 animate-spin" />
                <span role="status" className="flex-1 text-xs">{progress || (!online && connection) || "正在连接"}…</span>
                <Button type="button" variant="ghost" size="sm" onClick={cancel}>取消</Button>
            </div> : <>
                {file && <Button type="button" className="w-full justify-start" variant="ghost" size="sm" disabled={disabled} onClick={reconnect}><Unplug />重新连接</Button>}
                <Button type="button" className="w-full justify-start" size="sm" variant="ghost" disabled={disabled} onClick={() => choose(false)}><FolderOpen />{file ? sketchup ? "更换模型" : "更换图纸" : sketchup ? "打开 SketchUp 文件" : "打开 CAD 文件"}</Button>
                <Button type="button" className="w-full justify-start" size="sm" variant="ghost" disabled={disabled} onClick={() => choose(true)}><FilePlus2 />{sketchup ? "新建空白模型" : "新建空白图纸"}</Button>
            </>}
        </PopoverContent>
    </Popover>;
}

export function NativeFileCard({ thread, running }: { thread: CreateAgentThread; running: boolean }) {
    const { busy, perform } = useDrawingAction();
    const sketchup = !!thread.sketchup;
    const Icon = sketchup ? Box : PencilRuler;
    const drawing = thread.sketchup ?? thread.cad!;
    const saved = sketchup ? thread.sketchupSaved : thread.cadSaved;
    function act(action: "resume" | "export" | "reveal") {
        void perform(async signal => {
            const result = await (sketchup ? sketchupAction : drawingAction)(thread.id, drawing.id, action, signal);
            if (result.note) toast.warning(result.note);
            if (action === "export" && !result.cancelled) toast.success(sketchup ? "已另存 SKP 文件" : "已另存 DWG 文件");
        });
    }
    return <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3 text-sm">
        <Icon className="mx-1 size-5 text-muted-foreground" />
        <div className="min-w-0 flex-1"><p className="truncate font-medium">{drawing.name}</p><p className="text-xs text-muted-foreground">{sketchup ? "SketchUp 模型" : "DWG 工作副本"}{saved && ` · 上次保存 ${new Date(saved.at).toLocaleString()} · ${formatBytes(saved.bytes)}`}</p></div>
        {window.canvasDesktop?.[sketchup ? "sketchup" : "autocad"] && <>
            <Button size="sm" variant="ghost" disabled={running || busy} onClick={() => act("resume")}><FolderOpen />打开</Button>
            <Button size="sm" variant="ghost" disabled={running || busy} onClick={() => act("reveal")}><FolderSearch />定位文件</Button>
            <Button size="sm" variant="ghost" disabled={running || busy} onClick={() => act("export")}><Save />另存为</Button>
        </>}
    </div>;
}
