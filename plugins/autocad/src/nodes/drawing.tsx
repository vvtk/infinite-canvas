import React, { useEffect, useState } from "react";
import { DraftingCompass, FilePlus2, FolderOpen, MessageSquare } from "lucide-react";
import type { CanvasNodeContentProps, CanvasNodeContext, CanvasNodeDefinition } from "@infinite-canvas/plugin-sdk";
import { autoCadDrawing, imageNodeDefaultSize, type AutoCadCapability, type CadState } from "@infinite-canvas/plugin-sdk/builtin";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";

function open(ctx: CanvasNodeContext, blank?: boolean) {
    const host = ctx.plugin.capabilities.get<AutoCadCapability>(autoCadDrawing, ctx.scope);
    return host?.open({ nodeId: ctx.node.id, blank }).catch(error => {
        if (!ctx.scope.signal.aborted) console.error("[autocad] 打开会话失败", error);
    });
}

function DrawingCard({ ctx }: CanvasNodeContentProps) {
    const { node, theme, scope, plugin } = ctx;
    const [state, setState] = useState<CadState>();
    const [busy, setBusy] = useState(false);
    useEffect(() => plugin.capabilities.get<AutoCadCapability>(autoCadDrawing, scope)?.watch({ nodeId: node.id, update: setState }), [plugin, scope, node.id]);
    async function choose(blank?: boolean) {
        setBusy(true);
        try { await open(ctx, blank); } finally { setBusy(false); }
    }
    return <div className="flex size-full flex-col items-center justify-center gap-2 px-5 text-sm" style={{ color: theme.node.text }}>
        <DraftingCompass size={30} aria-hidden style={{ color: theme.node.muted }} />
        <strong className="max-w-full truncate font-medium" title={state?.name}>{state?.name || "AutoCAD"}</strong>
        <p role="status" className="text-xs" style={{ color: theme.node.muted }}>
            {busy ? "正在打开图纸…" : !state ? "正在读取…" : state.name ? [state.connected ? "AutoCAD 已连接" : "待连接", state.status, state.saved && "已保存"].filter(Boolean).join(" · ") : state.status || "支持 DWG、DXF"}
        </p>
        <div className="flex items-center gap-1" onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
            {state?.name ? <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => choose()}><MessageSquare />打开 CAD 对话</Button> : <>
                <Button type="button" variant="ghost" size="sm" disabled={busy || !state} onClick={() => choose(false)}><FolderOpen />打开文件</Button>
                <Button type="button" variant="ghost" size="sm" disabled={busy || !state} onClick={() => choose(true)}><FilePlus2 />新建图纸</Button>
            </>}
        </div>
    </div>;
}

export const drawing: CanvasNodeDefinition = {
    type: "autocad:drawing", title: "AutoCAD", icon: <DraftingCompass />,
    description: "连接本机 AutoCAD，在创作页操作 DWG 工作副本",
    defaultSize: imageNodeDefaultSize, hidePanel: true, hasSourceHandle: false,
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    Content: DrawingCard,
    onDoubleClick(ctx) { void open(ctx); return true; },
};
