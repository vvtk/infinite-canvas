import { Bot, FileText, Image, ImagePlus, Plus, Send, Square, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { CanvasTheme } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { CadAgent } from "./use-cad-agent";
import type { CadPlan } from "./task";

function actionLabel(action: CadPlan["actions"][number]) {
    switch (action.command) {
        case "line": return `画线 ${action.params.points.map(point => `(${point.join(", ")})`).join(" → ")}`;
        case "circle": return `画圆 (${action.params.center.join(", ")})，半径 ${action.params.radius}`;
        case "rectang": return `画矩形 (${action.params.p1.join(", ")}) → (${action.params.p2.join(", ")})`;
        case "save": return "保存 DXF 和缩略图到当前节点";
        case "export": return `导出 ${action.format.toUpperCase()}`;
    }
}

export function CadAgentPanel({ agent, ready, theme }: { agent: CadAgent; ready: boolean; theme: CanvasTheme }) {
    const end = useRef<HTMLDivElement>(null);
    useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [agent.turns, agent.approval]);
    return <aside aria-label="CAD 专属 Agent" className="flex min-h-0 min-w-0 flex-col md:w-88 md:shrink-0 max-md:h-2/5"
        style={{ background: theme.toolbar.panel, borderInlineStart: `1px solid ${theme.toolbar.border}` }}>
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
            <Bot size={17} aria-hidden /><h2 className="m-0 flex-1 text-sm font-medium">CAD 专属 Agent</h2>
            <Button variant="ghost" size="icon-sm" aria-label="新建 CAD 对话" title="新建 CAD 对话" disabled={!!agent.status} onClick={agent.newChat}><Plus /></Button>
        </header>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3 text-sm" aria-live="polite">
            {agent.turns.length === 0 && <div className="grid min-h-full content-center gap-2 px-2" style={{ color: theme.node.muted }}>
                <p className="my-0 text-center">查看图纸，或描述要绘制的内容</p>
                <Button type="button" variant="ghost" size="sm" onClick={() => agent.setPrompt("概括当前图纸的主要内容和图层")}>概括当前图纸</Button>
            </div>}
            {agent.turns.map(turn => <div key={turn.id} className="space-y-2">
                <p className="ml-7 mt-0 whitespace-pre-wrap wrap-anywhere rounded-lg bg-accent px-3 py-2">{turn.delegated && <span className="mb-1 block text-xs text-muted-foreground">画布 Agent 委派</span>}{turn.prompt}</p>
                {turn.result && <div className="whitespace-pre-wrap wrap-anywhere px-1">{turn.result.summary}
                    {turn.result.status === "applied" && <p className="mb-0 mt-1 text-xs text-muted-foreground">已完成 {turn.result.completed} 项操作</p>}
                </div>}
                {turn.error && <p className="m-0 wrap-anywhere px-1 text-destructive" role="alert">{turn.error}</p>}
            </div>)}
            {agent.approval && <section className="space-y-2 rounded-lg border border-border p-3" aria-label="确认 CAD 操作">
                <p className="m-0 whitespace-pre-wrap wrap-anywhere">{agent.approval.plan.summary}</p>
                <ol className="m-0 list-decimal space-y-1 break-words pl-5 text-xs">{agent.approval.plan.actions.map((action, index) => <li key={index}>{actionLabel(action)}</li>)}</ol>
                <div className="flex flex-wrap justify-end gap-1">
                    <Button variant="ghost" size="sm" onClick={() => agent.approval?.settle(false)}>拒绝</Button>
                    <Button size="sm" onClick={() => agent.approval?.settle(true)}>确认执行</Button>
                </div>
            </section>}
            {agent.status && !agent.approval && <p className="m-0 px-1 text-xs text-muted-foreground" role="status">{agent.status}</p>}
            <div ref={end} />
        </div>
        <form className="mx-3 mb-3 shrink-0 rounded-xl border border-border p-2" onSubmit={event => { event.preventDefault(); agent.submit(); }}>
            <textarea rows={2} aria-label="CAD 任务" placeholder="描述你想在图纸上完成的事…" className="block w-full resize-y bg-transparent p-1 text-sm outline-none placeholder:text-muted-foreground"
                value={agent.prompt} onChange={event => agent.setPrompt(event.target.value)} onKeyDown={event => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); agent.submit(); }
                }} />
            <div className="flex items-center gap-2">
                <select aria-label="CAD 文本模型" className="min-w-0 flex-1 rounded-md bg-accent px-2 py-1.5 text-xs" value={agent.model} onChange={event => agent.setModel(event.target.value)} disabled={!!agent.status}>
                    <option value="">当前画布文本模型</option>
                    {agent.models.map(model => <option key={model.value} value={model.value}>{model.label}</option>)}
                </select>
                {agent.status ? <Button type="button" variant="ghost" size="icon-sm" aria-label="停止 CAD 任务" onClick={agent.stop}><Square /></Button>
                    : <Button size="icon-sm" type="submit" aria-label="发送 CAD 任务" disabled={!ready || !agent.prompt.trim()}><Send /></Button>}
            </div>
        </form>
    </aside>;
}

export function CadReferences({ agent, disabled }: { agent: CadAgent; disabled: boolean }) {
    const picker = useRef<HTMLInputElement>(null);
    return <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
        <span>参考内容</span>
        {agent.references.map(ref => <div key={ref.id} className="inline-flex max-w-42 items-center gap-1 rounded-md border border-border px-1.5 py-0.5" title={ref.text ?? ref.name}>
            {ref.preview ? <img className="size-5 rounded object-cover" src={ref.preview} alt="" /> : ref.image ? <Image size={13} aria-hidden /> : <FileText size={13} aria-hidden />}
            <span className="truncate">{ref.name}</span>
            {ref.preview && <button type="button" aria-label={`移除 ${ref.name}`} disabled={disabled} className="p-1" onClick={() => agent.removeUpload(ref)}><X size={12} /></button>}
        </div>)}
        <Button size="icon-sm" type="button" variant="ghost" disabled={disabled || agent.uploading} aria-label="添加参考图片" title="添加参考图片" onClick={() => picker.current?.click()}><ImagePlus /></Button>
        <input ref={picker} type="file" accept="image/*" className="hidden" multiple onChange={event => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            void agent.addFiles(files);
        }} />
        {agent.referenceError && <span role="alert" className="text-destructive">{agent.referenceError}</span>}
    </div>;
}
