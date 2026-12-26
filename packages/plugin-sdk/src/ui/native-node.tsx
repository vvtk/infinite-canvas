import React, { useEffect, useState } from "react";
import { Box, DraftingCompass, Download, FilePlus2, FolderOpen, ImageDown, MessageSquare, Plug, RefreshCw } from "lucide-react";
import { autoCadDrawing, nodeResources, nodes, nodeTools, sketchupModel, type CadState, type NativeNodeAction, type SketchupCapability } from "../builtin";
import { nativeNodeTypes, nativeOriginal, nativeResource, nativeSourceDxf } from "../native-resource";
import type { Capability } from "../runtime/contracts";
import type { CanvasNodeContentProps, CanvasNodeContext, CanvasNodeDefinition, PluginContext } from "../types";
import { Button } from "./button";

function capability(type: string): Capability<SketchupCapability> {
    return type === nativeNodeTypes.cad ? autoCadDrawing : sketchupModel;
}

export function openNative(ctx: CanvasNodeContext, blank?: boolean, activate?: boolean) {
    const host = ctx.plugin.capabilities.get(capability(ctx.node.type), ctx.scope);
    return host?.open({ nodeId: ctx.node.id, blank, ...(ctx.node.type === nativeNodeTypes.sketchup && { activate }) });
}

export function NativeCard({ ctx }: CanvasNodeContentProps) {
    const { images, node, theme, scope, plugin } = ctx;
    const [state, setState] = useState<CadState>();
    const [busy, setBusy] = useState(false);
    const [preview, setPreview] = useState<{ key: string; url: string }>();
    const key = node.metadata?.mediaKind === "image" ? node.metadata.storageKey : undefined;
    const cad = node.type === nativeNodeTypes.cad;
    const Icon = cad ? DraftingCompass : Box;
    const app = cad ? "AutoCAD" : "SketchUp";
    useEffect(() => plugin.capabilities.get(capability(node.type), scope)?.watch({ nodeId: node.id, update: setState }), [plugin, scope, node.id, node.type]);
    useEffect(() => {
        if (!key) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([scope.signal, controller.signal]);
        let url: string | undefined;
        void (async () => {
            const image = await images.preview(key, signal) ?? await images.read(key, undefined, signal);
            signal.throwIfAborted();
            url = URL.createObjectURL(image);
            setPreview({ key, url });
        })().catch(error => { if (!signal.aborted) console.error("[native] 读取预览失败", error); });
        return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
    }, [images, scope.signal, key]);
    async function choose(blank?: boolean, activate?: boolean) {
        setBusy(true);
        try { await openNative(ctx, blank, activate); } finally { setBusy(false); }
    }
    const name = state?.name || nativeOriginal(node)?.name || app;
    const status = busy && !state?.status ? "正在打开…" : !state ? "正在读取…" : state.name
        ? [state.connected ? `${app} 已连接` : undefined, state.status || (!state.connected && "按需自动连接"), state.saved && "已保存"].filter(Boolean).join(" · ")
        : state.status || (cad ? "自动识别 DWG、DXF" : "自动识别 SKP");
    return <div className="flex size-full flex-col items-center justify-center gap-1 px-3 py-2 text-sm" style={{ color: theme.node.text }}>
        {preview && preview.key === key ? <img src={preview.url} alt={`${app} 当前视口`} draggable={false} className="min-h-0 w-full flex-1 object-contain" onError={() => setPreview(undefined)} />
            : <Icon size={30} aria-hidden style={{ color: theme.node.muted }} />}
        <strong className="max-w-full truncate font-medium" title={name}>{name}</strong>
        <p role="status" className="m-0 text-center text-xs" style={{ color: theme.node.muted }}>
            {status}{typeof node.metadata?.nativePreviewError === "string" && ` · ${node.metadata.nativePreviewError}`}
        </p>
        <div className="flex items-center gap-1" onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
            {state?.name ? <>
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => choose()}><MessageSquare />{cad ? "打开 CAD 对话" : "继续建模"}</Button>
                {!cad && <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => choose(undefined, true)}><FolderOpen />打开模型</Button>}
            </> : <>
                <Button type="button" variant="ghost" size="sm" disabled={busy || !state} onClick={() => choose(false)}><FolderOpen />打开文件</Button>
                <Button type="button" variant="ghost" size="sm" disabled={busy || !state} onClick={() => choose(true)}><FilePlus2 />{cad ? "新建图纸" : "新建模型"}</Button>
            </>}
        </div>
    </div>;
}

export function registerNativeNode(ctx: PluginContext, kind: keyof typeof nativeNodeTypes, definition: CanvasNodeDefinition) {
    const type = nativeNodeTypes[kind];
    const contract = capability(type);
    if (!ctx.capabilities.get(contract, ctx.scope)) return;
    const releases = [
        ctx.extensions.contribute(nodes, { id: type, value: definition }),
        ctx.extensions.contribute(nodeResources, { id: type, value: nativeResource(type) }),
    ];
    const actions: [NativeNodeAction, string, React.ReactNode][] = [
        ["reconnect", "重新连接", <Plug />], ["refresh", "刷新预览", <RefreshCw />], ["reveal", "定位工作副本", <FolderOpen />],
    ];
    for (const [action, label, icon] of actions) {
        releases.push(ctx.extensions.contribute(nodeTools, { id: `${ctx.id}:${action}`, value: {
            resolve: view => view.node.type !== type ? null : { title: label, label, icon, async run() {
                await view.plugin.capabilities.get(contract, view.scope)?.action({ nodeId: view.node.id, action });
            } },
        } }));
    }
    for (const [id, label] of [["png", "导出效果图"], ["file", "导出工程文件"], ["dxf", "导出原始 DXF"]]) {
        if (id === "dxf" && kind !== "cad") continue;
        const image = id === "png";
        releases.push(ctx.extensions.contribute(nodeTools, { id: `${ctx.id}:${id}`, value: {
            resolve(view) {
                if (view.node.type !== type) return null;
                const original = id === "dxf" ? nativeSourceDxf(view.node) : nativeOriginal(view.node);
                const key = image ? view.node.metadata?.storageKey : original?.storageKey;
                if (!key) return null;
                return { title: label, label, icon: image ? <ImageDown /> : <Download />, async run() {
                    const blob = await (image ? view.images : view.media).read(key, undefined, view.scope.signal);
                    view.scope.signal.throwIfAborted();
                    const link = document.createElement("a");
                    link.href = URL.createObjectURL(blob);
                    link.download = image ? `${original?.name.replace(/\.[^.]+$/, "") ?? view.node.title}.png` : original!.name;
                    try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(link.href), 0); }
                } };
            },
        } }));
    }
    return () => { for (const release of releases) release(); };
}
