import { useLayoutEffect } from "react";
import { bindHostActions } from "@workbench/lib/canvas/host-actions";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import { readNodeResource } from "@workbench/lib/canvas/node-registry";
import { pluginRegistry } from "@workbench/lib/plugins/registry";
import { requireVideoFrameSource } from "@workbench/lib/canvas/canvas-video-frame";
import { useCanvasVideoToolStore } from "@workbench/stores/canvas/use-canvas-video-tool-store";

export function useVideoTools(session: CanvasSession) {
    useLayoutEffect(() => {
        const store = useCanvasVideoToolStore;
        const release = bindHostActions(session, {
            nodeOpenVideoTool: (input, context) => {
                const node = context.canvas?.getNodes().find(item => item.id === input.nodeId);
                const source = requireVideoFrameSource(node ? readNodeResource(node, "execute", context.scope) : null);
                session.setSelection({ nodeIds: [input.nodeId], connectionId: null }, { kind: "ui" });
                for (const video of document.querySelectorAll<HTMLVideoElement>("video[data-canvas-video]")) {
                    if (video.dataset.canvasVideo === input.nodeId) video.pause();
                }
                store.getState().open({ sessionId: session.id, nodeId: input.nodeId, mode: input.mode, source });
            },
        });
        const check = () => {
            const tool = store.getState().tool;
            if (!tool || tool.sessionId !== session.id) return;
            try {
                session.signal.throwIfAborted();
                const snapshot = session.getSnapshot();
                if (snapshot.selection.nodeIds.length !== 1 || snapshot.selection.nodeIds[0] !== tool.nodeId) return store.getState().close();
                const node = snapshot.nodes.find(item => item.id === tool.nodeId);
                requireVideoFrameSource(node ? readNodeResource(node, "render") : null, tool.source);
            } catch { store.getState().close(); }
        };
        const stop = session.subscribe(check);
        const stopRegistry = pluginRegistry.subscribeAll(check);
        session.signal.addEventListener("abort", check);
        return () => {
            release(); stop(); stopRegistry();
            session.signal.removeEventListener("abort", check);
            if (store.getState().tool?.sessionId === session.id) store.getState().close();
        };
    }, [session]);
}
