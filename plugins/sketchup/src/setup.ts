import type { PluginContext } from "@infinite-canvas/plugin-sdk";
import { registerNativeNode } from "@infinite-canvas/plugin-sdk/ui/native-node";
import { model } from "./nodes/model";

export function setup(ctx: PluginContext) {
    return registerNativeNode(ctx, "sketchup", model);
}
