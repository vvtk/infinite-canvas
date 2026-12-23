import { agentTools, commands } from "@infinite-canvas/plugin-sdk/builtin";
import { delegate, delegateTool } from "./commands/delegate";
import type { PluginContext } from "@infinite-canvas/plugin-sdk";
import { registerNativeNode } from "@infinite-canvas/plugin-sdk/ui/native-node";
import { model } from "./nodes/model";

export function setup(ctx: PluginContext) {
    const stopNode = registerNativeNode(ctx, "sketchup", model);
    if (!stopNode) return;
    const id = delegate.command.id;
    const stopCommand = ctx.extensions.contribute(commands, { id, value: delegate });
    const stopTool = ctx.extensions.contribute(agentTools, { id, value: delegateTool });
    return () => { stopTool(); stopCommand(); stopNode(); };
}
