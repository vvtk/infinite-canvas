import React, { useEffect, useState } from "react";
import { Box, FilePlus2, FolderOpen, MessageSquare } from "lucide-react";
import type { CanvasNodeContentProps, CanvasNodeContext, CanvasNodeDefinition } from "@infinite-canvas/plugin-sdk";
import { sketchupModel, imageNodeDefaultSize, type SketchupCapability, type SketchupState } from "@infinite-canvas/plugin-sdk/builtin";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";

function open(ctx: CanvasNodeContext, blank?: boolean, activate?: boolean) {
    const host = ctx.plugin.capabilities.get<SketchupCapability>(sketchupModel, ctx.scope);
    return host?.open({ nodeId: ctx.node.id, blank, activate }).catch(error => {
        if (!ctx.scope.signal.aborted) console.error("[sketchup] 打开会话失败", error);
    });
}

function ModelCard({ ctx }: CanvasNodeContentProps) {
    const { node, theme, scope, plugin } = ctx;
    const [state, setState] = useState<SketchupState>();
    const [busy, setBusy] = useState(false);
    useEffect(() => plugin.capabilities.get<SketchupCapability>(sketchupModel, scope)?.watch({ nodeId: node.id, update: setState }), [plugin, scope, node.id]);
    async function choose(blank?: boolean, activate?: boolean) {
        setBusy(true);
        try { await open(ctx, blank, activate); } finally { setBusy(false); }
    }
    return <div className="flex size-full flex-col items-center justify-center gap-2 px-5 text-sm" style={{ color: theme.node.text }}>
        <Box size={30} aria-hidden style={{ color: theme.node.muted }} />
        <strong className="max-w-full truncate font-medium" title={state?.name}>{state?.name || "SketchUp"}</strong>
        <p role="status" className="text-xs" style={{ color: theme.node.muted }}>
            {busy ? "正在打开模型…" : !state ? "正在读取…" : state.name ? [state.connected ? "SketchUp 已连接" : "待连接", state.status, state.saved && "已保存"].filter(Boolean).join(" · ") : state.status || "支持 SKP"}
        </p>
        <div className="flex items-center gap-1" onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
            {state?.name ? <>
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => choose()}><MessageSquare />继续建模</Button>
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => choose(undefined, true)}><FolderOpen />打开模型</Button>
            </> : <>
                <Button type="button" variant="ghost" size="sm" disabled={busy || !state} onClick={() => choose(false)}><FolderOpen />打开文件</Button>
                <Button type="button" variant="ghost" size="sm" disabled={busy || !state} onClick={() => choose(true)}><FilePlus2 />新建模型</Button>
            </>}
        </div>
    </div>;
}

export const model: CanvasNodeDefinition = {
    type: "sketchup:model", title: "SketchUp", icon: <Box />,
    description: "连接本机 SketchUp，在创作页操作 SKP 工作副本",
    defaultSize: imageNodeDefaultSize, hidePanel: true, hasSourceHandle: false,
    appearance: { background: "fill", border: "normal", bottomGradient: false },
    Content: ModelCard,
    onDoubleClick(ctx) { void open(ctx); return true; },
};
