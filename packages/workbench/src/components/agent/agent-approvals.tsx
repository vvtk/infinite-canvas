import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { useApprovals } from "@workbench/services/agent/runtime";

export function AgentApprovals({ session, nodeTitle }: { session?: string; nodeTitle?: string }) {
    const requests = useApprovals(state => state.requests);
    return requests.filter(r => r.session === session).map(r => (
        <section key={r.id} aria-live="polite" className="my-2 rounded-lg border bg-popover p-3 text-sm text-popover-foreground">
            <strong className="wrap-anywhere">{nodeTitle && `${nodeTitle} · `}{r.source || "Codex"} 请求{r.title}</strong>
            <p className="my-1 break-all text-xs text-muted-foreground">{r.workbench ? "操作" : r.previewPng ? "场景" : r.source === "AutoCAD" ? "目标工作副本" : "工作目录"} {r.directory}</p>
            {!r.workbench && r.source === "AutoCAD" && <p className="mb-2 text-xs text-destructive">请核对完整操作。删除图元可能无法恢复，原生命令和 AutoLISP 还可能修改其他图纸或本机文件。</p>}
            {r.previewPng && <img className="my-2 max-h-72 max-w-full object-contain" alt={`${r.directory} 试拍`} src={`data:image/png;base64,${r.previewPng}`} />}
            <details open={!!r.previewPng || r.source === "AutoCAD"}><summary className="cursor-pointer">查看详情</summary><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs">{r.detail}</pre></details>
            <div className="mt-2 flex justify-end gap-2"><Button variant="outline" size="sm" onClick={() => r.decide(false)}>拒绝</Button><Button size="sm" onClick={() => r.decide(true)}>{r.previewPng ? "保存并导出" : r.source === "AutoCAD" ? "仅允许这一次" : "允许"}</Button></div>
        </section>
    ));
}

export const pluginApprovalHostId = "plugin-approvals";

export function PluginApprovals() {
    const requests = useApprovals(state => state.requests);
    const sessions = new Set(requests.map(r => r.session).filter(id => id.startsWith("plugin:")));
    return <aside id={pluginApprovalHostId} aria-label="插件操作审批" data-canvas-shortcuts-ignore data-canvas-no-zoom
        className="fixed right-4 bottom-4 z-[1200] max-h-[85dvh] w-[min(380px,90vw)] overflow-auto overscroll-contain shadow-lg empty:hidden">
        {[...sessions].map(session => <AgentApprovals key={session} session={session} />)}
    </aside>;
}
