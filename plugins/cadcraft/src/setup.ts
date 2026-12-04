import type { PluginContext } from "@infinite-canvas/plugin-sdk";
import { nodeOpenPanel } from "@infinite-canvas/plugin-sdk/builtin";
import { registerCadPanel } from "./agent/session";

export function setup(ctx: PluginContext) {
    return registerCadPanel((nodeId, scope, signal) => ctx.commands.execute(nodeOpenPanel, { nodeId }, { scope, signal }));
}
