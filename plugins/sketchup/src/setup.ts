import type { PluginContext } from "@infinite-canvas/plugin-sdk";
import { sketchupModel, nodes, type SketchupCapability } from "@infinite-canvas/plugin-sdk/builtin";
import { model } from "./nodes/model";

export function setup(ctx: PluginContext) {
    if (!ctx.capabilities.get<SketchupCapability>(sketchupModel, ctx.scope)) return;
    return ctx.extensions.contribute(nodes, { id: model.type, value: model });
}
