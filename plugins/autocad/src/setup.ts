import { agentTools, commands } from "@infinite-canvas/plugin-sdk/builtin";
import { delegate, delegateTool } from "./commands/delegate";
import type { PluginContext } from "@infinite-canvas/plugin-sdk";
import { registerNativeNode } from "@infinite-canvas/plugin-sdk/ui/native-node";
import { drawing } from "./nodes/drawing";

export function setup(ctx: PluginContext) {
    const stopNode = registerNativeNode(ctx, "cad", drawing);
    if (!stopNode) return;
    const id = delegate.command.id;
    const stopCommand = ctx.extensions.contribute(commands, { id, value: delegate });
    const stopTool = ctx.extensions.contribute(agentTools, { id, value: delegateTool });
    return () => { stopTool(); stopCommand(); stopNode(); };
}
