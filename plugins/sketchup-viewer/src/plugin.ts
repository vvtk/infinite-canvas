import { contribute, definePlugin } from "@infinite-canvas/plugin-sdk";
import { menus, nodeResources, nodes, nodeTools } from "@infinite-canvas/plugin-sdk/builtin";
import { sketchup } from "./nodes/sketchup";
import { importSketchUp, openSketchUp, sketchUpDownloads } from "./nodes/model-tools";
import { sketchupResource } from "./nodes/model-resource";

export default definePlugin({
    contributions: [
        contribute(nodes, { id: sketchup.type, value: sketchup }),
        contribute(nodeResources, { id: sketchup.type, value: sketchupResource }),
        contribute(nodeTools, { id: "sketchup-viewer:open", value: openSketchUp }),
        contribute(nodeTools, { id: "sketchup-viewer:import", value: importSketchUp }),
        contribute(menus, { id: sketchUpDownloads.id, value: sketchUpDownloads }),
    ],
});
