import { contribute, definePlugin } from "@infinite-canvas/plugin-sdk";
import { nodeResources, nodes, nodeTools } from "@infinite-canvas/plugin-sdk/builtin";
import { cadDrawing, downloadDrawing, editDrawing } from "./nodes/cad";
import { cadResource } from "./nodes/drawing";

export default definePlugin({
    contributions: [
        contribute(nodes, { id: cadDrawing.type, value: cadDrawing }),
        contribute(nodeResources, { id: cadDrawing.type, value: cadResource }),
        contribute(nodeTools, { id: "cadcraft:edit", value: editDrawing }),
        contribute(nodeTools, { id: "cadcraft:download", value: downloadDrawing }),
    ],
});
