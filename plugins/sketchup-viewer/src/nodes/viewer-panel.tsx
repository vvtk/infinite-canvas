import { useCallback, useRef, useState } from "react";
import type { CanvasNodePanelProps } from "@infinite-canvas/plugin-sdk";
import { canvasImportMedia } from "@infinite-canvas/plugin-sdk/builtin";
import type { SavedView, ViewerAction } from "../session";
import { Viewer } from "../viewer/viewer";
import { takeModelImport } from "./model-import";
import "../viewer/viewer.css";
import "../viewer/agent-layout.css";
import type { ViewerBridge } from "../agent/viewer-bridge";
import { useSketchupAgent } from "../agent/use-sketchup-agent";

export default function ViewerPanel({ ctx, onClose }: CanvasNodePanelProps) {
    const current = useRef({ ctx, onClose });
    current.current = { ctx, onClose };
    const bridge = useRef<ViewerBridge | null>(null);
    const [viewerReady, setViewerReady] = useState(false);
    const request = useCallback(async (action: ViewerAction, signal: AbortSignal) => {
        const { ctx: owner, onClose: close } = current.current;
        signal.throwIfAborted();
        switch (action.action) {
            case "load": {
                const metadata = owner.getNode(owner.node.id)?.metadata;
                const view = (metadata?.sketchupView as SavedView | undefined) ?? null;
                const key = metadata?.attachments?.find(item => item.slot === view?.slot)?.storageKey;
                const file = key ? await owner.media.read(key, undefined, signal).catch(() => null) : null;
                signal.throwIfAborted();
                return { view, file, importFile: takeModelImport(owner), hasThumbnail: metadata?.mediaKind === "image" && Boolean(metadata.storageKey) };
            }
            case "save":
                try {
                    const thumbnail = await owner.images.store(action.image, signal, { thumbnail: true });
                    URL.revokeObjectURL(thumbnail.url);
                    signal.throwIfAborted();
                    if (!thumbnail.storageKey) throw new Error("无法存储视角缩略图");
                    await owner.updateMetadata({
                        sketchupView: action.view,
                        mediaKind: "image",
                        storageKey: thumbnail.storageKey,
                        mimeType: thumbnail.mimeType,
                    }, {
                        keys: [action.view.slot], files: action.file ? [{ key: action.view.slot, file: action.file }] : [],
                    });
                } catch (error) {
                    console.error("[sketchup-viewer] 保存节点失败", error);
                    throw new Error("无法保存节点，请重试");
                }
                return;
            case "capture":
                try {
                    await owner.commands.execute(canvasImportMedia, {
                        sourceNodeId: owner.node.id,
                        files: [new File([action.image], action.name, { type: "image/png" })],
                    }, { scope: owner.scope, signal });
                } catch (error) {
                    console.error("[sketchup-viewer] 写入截图失败", error);
                    throw new Error("截图未保存，请检查画布后重试");
                }
                return;
            case "close":
                close();
        }
    }, []);
    const agent = useSketchupAgent(ctx, { bridge, ready: viewerReady });
    return <Viewer ctx={ctx} request={request} scope={ctx.scope.signal} agent={agent} bridgeRef={bridge} onReadyChange={setViewerReady} />;
}
