import { contribute, definePlugin } from "@infinite-canvas/plugin-sdk";
import { agentTools, commands, nodeResources, nodes, nodeTools } from "@infinite-canvas/plugin-sdk/builtin";
import { cadDrawing, downloadDrawing, editDrawing, importDrawingTool } from "./nodes/cad";
import { cadResource } from "./nodes/drawing";
import { cadDelegate } from "./api/delegate";
import { cadDelegateCommand, cadDelegateTool } from "./commands/delegate";
import { setup } from "./setup";

export default definePlugin({
    setup,
    contributions: [
        contribute(commands, { id: cadDelegate.id, value: cadDelegateCommand }),
        contribute(agentTools, { id: cadDelegate.id, value: cadDelegateTool }),
        contribute(nodes, { id: cadDrawing.type, value: cadDrawing }),
        contribute(nodeResources, { id: cadDrawing.type, value: cadResource }),
        contribute(nodeTools, { id: "cadcraft:edit", value: editDrawing }),
        contribute(nodeTools, { id: "cadcraft:import", value: importDrawingTool }),
        contribute(nodeTools, { id: "cadcraft:download", value: downloadDrawing }),
    ],
});
