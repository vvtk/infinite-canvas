import { useEffect, useRef } from "react";
import type { CanvasNodePanelProps } from "@infinite-canvas/plugin-sdk";
import { canvasImportMedia } from "@infinite-canvas/plugin-sdk/builtin";
import { viewerHandshake, type HostMessage, type LoadedView, type SavedView, type ViewerAction } from "../session";
import html from "sketchup:document";

const colors = {
    "--background": "--canvas-canvas-background",
    "--panel": "--canvas-node-panel",
    "--text": "--canvas-node-text",
    "--muted": "--canvas-node-muted",
    "--border": "--canvas-node-stroke",
    "--active": "--canvas-toolbar-activeBg",
};

export default function ViewerPanel({ ctx, onClose }: CanvasNodePanelProps) {
    const container = useRef<HTMLDivElement>(null);
    const session = useRef({ ctx, onClose });
    session.current = { ctx, onClose };
    useEffect(() => {
        const { ctx: owner, onClose: close } = session.current;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, owner.scope.signal]);
        const { port1: port, port2 } = new MessageChannel();
        const frame = document.createElement("iframe");
        frame.title = "SketchUp 查看器";
        frame.setAttribute("sandbox", "allow-scripts");
        frame.style.cssText = "display:block;width:100%;height:100%;border:0";
        const root = document.documentElement;
        const send = (message: HostMessage) => { if (!signal.aborted) port.postMessage(message); };
        const syncTheme = () => {
            const style = getComputedStyle(root);
            send({ type: "theme", dark: root.classList.contains("dark"), variables: Object.fromEntries(
                Object.entries(colors).map(([key, variable]) => [key, style.getPropertyValue(variable).trim()]),
            ) });
        };
        const observer = new MutationObserver(syncTheme);
        const unsubTheme = owner.plugin.appearance.subscribe(syncTheme);
        let pending = Promise.resolve();
        const release = owner.plugin.onDispose(() => pending);

        async function run(message: ViewerAction): Promise<LoadedView | undefined> {
            signal.throwIfAborted();
            switch (message.action) {
                case "load": {
                    const metadata = owner.getNode(owner.node.id)?.metadata;
                    const view = (metadata?.sketchupView as SavedView | undefined) ?? null;
                    const key = metadata?.attachments?.find(item => item.slot === view?.slot)?.storageKey;
                    const file = key ? await owner.media.read(key, undefined, signal).catch(() => null) : null;
                    return { view, file };
                }
                case "save":
                    await owner.updateMetadata({ sketchupView: message.view }, {
                        keys: [message.view.slot], files: message.file ? [{ key: message.view.slot, file: message.file }] : [],
                    });
                    return;
                case "capture":
                    await owner.commands.execute(canvasImportMedia, {
                        sourceNodeId: owner.node.id,
                        files: [new File([message.image], message.name, { type: "image/png" })],
                    }, { scope: owner.scope, signal });
                    return;
                case "close":
                    close();
            }
        }

        port.onmessage = ({ data }: MessageEvent<ViewerAction & { id: number }>) => {
            pending = pending.then(async () => {
                try {
                    const value = await run(data);
                    send({ type: "response", id: data.id, ok: true, value });
                } catch (error) {
                    if (!signal.aborted) console.error("[plugins] sketchup-viewer", data.action, error);
                    send({ type: "response", id: data.id, ok: false, error: data.action === "capture" ? "截图未保存，请检查画布后重试" : "无法读取或保存节点，请重试" });
                }
            });
        };
        frame.onload = () => {
            if (signal.aborted) return;
            frame.contentWindow?.postMessage(viewerHandshake, "*", [port2]);
            syncTheme();
        };
        frame.srcdoc = html;
        container.current!.append(frame);
        observer.observe(root, { attributes: true, attributeFilter: ["class", "style"] });
        return () => {
            controller.abort();
            void release();
            observer.disconnect();
            unsubTheme();
            port.close();
            frame.remove();
        };
    }, [ctx.node.id, ctx.scope.projectId]);
    return <div className="h-full w-full" ref={container} />;
}
