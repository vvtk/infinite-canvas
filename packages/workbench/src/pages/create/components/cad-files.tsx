import { createSketchupModel, sketchupAction, useSketchupConnections } from "@workbench/services/create/sketchup";
import { Box, FilePlus2, FolderOpen, FolderSearch, LoaderCircle, PencilRuler, Save, Unplug } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { formatBytes } from "@workbench/lib/image-utils";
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

export function NativeFilePicker({ action, sketchup, session, project, model, disabled, onOpen }: {
    action: ReturnType<typeof useDrawingAction>;
    sketchup: boolean; session?: string; project?: string; model?: string; disabled: boolean; onOpen: (id: string) => void;
}) {
    const file = useThreads(s => s.threads.find(t => t.id === session)?.[sketchup ? "sketchup" : "cad"]);
    const app = sketchup ? "SketchUp" : "AutoCAD";
    const Icon = sketchup ? Box : PencilRuler;
    const [progress, setProgress] = useState("");
    const connection = useSketchupConnections(s => session && s[session]);
    const cadReady = useCadConnections(s => !!session && s[session]);
    const online = sketchup ? connection === "已连接" : cadReady;
    const status = useAgentRuns(s => session && s.runs[createKey(session)] && s.statuses[createKey(session)]);
    const { busy, perform, cancel } = action;
    const choose = (blank: boolean) => perform(async signal => {
        const thread = useThreads.getState().threads.find(t => t.id === session);
        if (thread?.pendingFile) return choosePendingFile(thread, blank, signal);
        const id = sketchup ? await createSketchupModel(blank, project, file?.origin, signal, model, setProgress)
            : await createDrawing(blank, project, file?.origin, signal, model);
        if (id && !signal.aborted) onOpen(id);
    });
    const reconnect = () => perform(async signal => {
        setProgress("");
        const result = await (sketchup ? sketchupAction : drawingAction)(session!, file!.id, "resume", signal);
        if (result.note) toast.warning(result.note);
    });
    return <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed px-3 py-2 text-sm" role="group" aria-label={`${app} 工作副本`}>
        {busy ? <><LoaderCircle className="size-4 animate-spin" /><span role="status" className="flex-1">{sketchup ? progress || connection || "连接中" : "正在准备工作副本并连接 AutoCAD"}…</span><Button variant="ghost" size="sm" onClick={cancel}>取消</Button></> : <>
            {file ? <>
                <Icon className="size-4 shrink-0" /><span className="max-w-[40%] truncate font-medium" title={file.name}>{file.name}</span>
                <span className="text-xs text-muted-foreground">工作副本</span>
                <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground"><span className={`size-1.5 rounded-full ${online ? "bg-primary" : "bg-muted-foreground"}`} />{status || (online ? `${app} 已连接` : sketchup && connection || "待连接")}</span>
                {!online && <Button variant="outline" size="sm" disabled={disabled} onClick={reconnect}><Unplug />重新连接</Button>}
                <span className="flex-1" />
            </> : <span role="status" className="flex-auto text-xs text-muted-foreground">
                {status === "排队中" ? sketchup && connection || `正在准备 ${app} 工作副本…` : `直接描述需求，AI 会按需新建或请你选择 ${sketchup ? "SKP" : "DWG、DXF"} 文件`}
            </span>}
            <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => choose(false)}><FolderOpen />{file ? sketchup ? "更换模型" : "更换图纸" : sketchup ? "打开 SketchUp 文件" : "打开 CAD 文件"}</Button>
            <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => choose(true)}><FilePlus2 />{sketchup ? "新建空白模型" : "新建空白图纸"}</Button>
        </>}
    </div>;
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
