import type { PluginContext } from "@infinite-canvas/plugin-sdk";
import { registerNativeNode } from "@infinite-canvas/plugin-sdk/ui/native-node";
import { drawing } from "./nodes/drawing";

export function setup(ctx: PluginContext) {
    return registerNativeNode(ctx, "cad", drawing);
}
