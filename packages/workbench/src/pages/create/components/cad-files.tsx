import { FilePlus2, FolderOpen, FolderSearch, LoaderCircle, PencilRuler, Save, Unplug } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { createDrawing, drawingAction, useCadConnections } from "@workbench/services/create/autocad";
import { useThreads, type CreateAgentThread } from "@workbench/services/create/agent-logs";
import { LocalAgentError } from "@workbench/services/agent/local";
import { createKey, useAgentRuns } from "@workbench/stores/use-agent-runs";

function useDrawingAction() {
    const current = useRef<AbortController | undefined>(undefined);
    const [busy, setBusy] = useState(false);
    useEffect(() => () => current.current?.abort(), []);
    async function perform(task: (signal: AbortSignal) => Promise<void>) {
        if (current.current) return;
        const { signal } = current.current = new AbortController();
        setBusy(true);
        try { await task(signal); }
        catch (error) {
            if (!signal.aborted) toast.error(error instanceof LocalAgentError ? error.message : "图纸操作未完成，请检查本机服务与工作目录");
        } finally { current.current = undefined; setBusy(false); }
    }
    return { busy, perform, cancel: () => current.current?.abort() };
}

export function CadPicker({ session, project, model, disabled, onOpen }: {
    session?: string; project?: string; model?: string; disabled: boolean; onOpen: (id: string) => void;
}) {
    const cad = useThreads(s => s.threads.find(t => t.id === session)?.cad);
    const online = useCadConnections(s => !!session && s[session]);
    const status = useAgentRuns(s => session && s.runs[createKey(session)] && s.statuses[createKey(session)]);
    const { busy, perform, cancel } = useDrawingAction();
    const choose = (blank: boolean) => perform(async signal => {
        const id = await createDrawing(blank, project, cad?.origin, signal, model);
        if (id && !signal.aborted) onOpen(id);
    });
    const reconnect = () => perform(async signal => {
        const result = await drawingAction(session!, cad!.id, "resume", signal);
        if (result.note) toast.warning(result.note);
    });
    return <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed px-3 py-2 text-sm" role="group" aria-label="AutoCAD 工作图纸">
        {busy ? <><LoaderCircle className="size-4 animate-spin" /><span role="status" className="flex-1">正在准备工作副本并连接 AutoCAD…</span><Button variant="ghost" size="sm" onClick={cancel}>取消</Button></> : <>
            {cad ? <>
                <PencilRuler className="size-4 shrink-0" /><span className="max-w-[40%] truncate font-medium" title={cad.name}>{cad.name}</span>
                <span className="text-xs text-muted-foreground">工作副本</span>
                <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground"><span className={`size-1.5 rounded-full ${online ? "bg-primary" : "bg-muted-foreground"}`} />{status || (online ? "AutoCAD 已连接" : "待连接")}</span>
                {!online && <Button variant="outline" size="sm" disabled={disabled} onClick={reconnect}><Unplug />重新连接</Button>}
                <span className="flex-1" />
            </> : null}
            <Button type="button" size="sm" variant={cad ? "ghost" : "outline"} disabled={disabled} onClick={() => choose(false)}><FolderOpen />{cad ? "更换图纸" : "打开 CAD 文件"}</Button>
            <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => choose(true)}><FilePlus2 />新建空白图纸</Button>
            {!cad && <span className="text-xs text-muted-foreground">支持 DWG、DXF · 仅编辑工作副本</span>}
        </>}
    </div>;
}

export function CadFileCard({ thread, running }: { thread: CreateAgentThread; running: boolean }) {
    const { busy, perform } = useDrawingAction();
    const drawing = thread.cad!;
    function act(action: "resume" | "export" | "reveal") {
        void perform(async signal => {
            const result = await drawingAction(thread.id, drawing.id, action, signal);
            if (result.note) toast.warning(result.note);
            if (action === "export" && !result.cancelled) toast.success("已另存 DWG 文件");
        });
    }
    return <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3 text-sm">
        <PencilRuler className="mx-1 size-5 text-muted-foreground" />
        <div className="min-w-0 flex-1"><p className="truncate font-medium">{drawing.name}</p><p className="text-xs text-muted-foreground">DWG 工作副本{thread.cadSaved && ` · 上次保存 ${new Date(thread.cadSaved.at).toLocaleString()} · ${thread.cadSaved.bytes.toLocaleString()} 字节`}</p></div>
        {window.canvasDesktop?.autocad && <>
            <Button size="sm" variant="ghost" disabled={running || busy} onClick={() => act("resume")}><FolderOpen />打开</Button>
            <Button size="sm" variant="ghost" disabled={running || busy} onClick={() => act("reveal")}><FolderSearch />定位文件</Button>
            <Button size="sm" variant="ghost" disabled={running || busy} onClick={() => act("export")}><Save />另存为</Button>
        </>}
    </div>;
}
