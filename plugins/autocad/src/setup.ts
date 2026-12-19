import type { PluginContext } from "@infinite-canvas/plugin-sdk";
import { autoCadDrawing, nodes, type AutoCadCapability } from "@infinite-canvas/plugin-sdk/builtin";
import { drawing } from "./nodes/drawing";

export function setup(ctx: PluginContext) {
    if (!ctx.capabilities.get<AutoCadCapability>(autoCadDrawing, ctx.scope)) return;
    return ctx.extensions.contribute(nodes, { id: drawing.type, value: drawing });
}
