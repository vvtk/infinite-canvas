import type { CommandContext } from "@infinite-canvas/plugin-sdk";
import { nodeOpenPanel } from "@infinite-canvas/plugin-sdk/builtin";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { executeCommand } from "@workbench/lib/plugins/commands";
import { pluginRegistry } from "@workbench/lib/plugins/registry";
import type { CanvasSession } from "./canvas-session";
import { captureVideoFrame, requireVideoFrameSource } from "./canvas-video-frame";
import { saveVideoToolFiles } from "./video-tool-results";
import { readNodeResource } from "./node-registry";
import { bindHostActions } from "./host-actions";

type FrameResource = NonNullable<ReturnType<typeof readNodeResource>>;

export function registerVideoFrameCommand(session: CanvasSession) {
    const getVideo = (nodeId: string, context: CommandContext, expected?: FrameResource) => {
        context.signal.throwIfAborted();
        if (session.signal.aborted || context.canvas?.projectId !== session.projectId) throw new PluginError("PLUGIN_PROJECT_CHANGED");
        const node = context.canvas.getNodes().find((item) => item.id === nodeId);
        if (!node) throw new PluginError("PLUGIN_NOT_FOUND");
        return { node, resource: requireVideoFrameSource(readNodeResource(node, "execute", context.scope), expected) };
    };
    return bindHostActions(session, {
        nodeCaptureVideoFrame: async (input, context) => {
            const { resource } = getVideo(input.nodeId, context);
            const canvas = context.canvas!;
            const controller = new AbortController();
            const signal = AbortSignal.any([context.signal, session.signal, resource.signal, controller.signal]);
            const current = () => {
                signal.throwIfAborted();
                return getVideo(input.nodeId, context, resource).node;
            };
            const check = () => {
                try { current(); }
                catch (error) { controller.abort(error); }
            };
            const unsubscribe = session.subscribe(check);
            const unsubscribeRegistry = pluginRegistry.subscribeAll(check);
            try {
                const blob = await captureVideoFrame(resource, input.position, input.position === "current" ? input.currentTime : 0, signal);
                current();
                const node = current();
                let ids: string[] = [];
                await saveVideoToolFiles(session, node.id, resource, [new File([blob], `${node.title || "视频"} ${{ first: "首帧", last: "尾帧", current: "当前帧" }[input.position]}.png`, { type: "image/png" })], signal, value => { ids = value; });
                signal.throwIfAborted();
                session.setSelection({ nodeIds: ids, connectionId: null }, { kind: "ui" });
                await executeCommand(nodeOpenPanel, { nodeId: ids[0] }, { scope: context.scope, signal, session });
                return canvas.getSnapshot();
            } catch (error) {
                if (resource.signal.aborted && !context.signal.aborted && !session.signal.aborted) throw new PluginError("PLUGIN_INACTIVE", { cause: error });
                throw error;
            } finally {
                unsubscribe();
                unsubscribeRegistry();
            }
        },
    });
}
