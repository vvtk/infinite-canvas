import { contribute, definePlugin } from "@infinite-canvas/plugin-sdk";
import { nodeResources, nodes } from "@infinite-canvas/plugin-sdk/builtin";
import { sketchup } from "./nodes/sketchup";
import { sketchupResource } from "./nodes/model-resource";

export default definePlugin({
    contributions: [
        contribute(nodes, { id: sketchup.type, value: sketchup }),
        contribute(nodeResources, { id: sketchup.type, value: sketchupResource }),
    ],
});
