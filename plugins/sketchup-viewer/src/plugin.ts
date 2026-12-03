import { contribute, definePlugin } from "@infinite-canvas/plugin-sdk";
import { nodes } from "@infinite-canvas/plugin-sdk/builtin";
import { sketchup } from "./nodes/sketchup";

export default definePlugin({
    contributions: [contribute(nodes, { id: sketchup.type, value: sketchup })],
});
