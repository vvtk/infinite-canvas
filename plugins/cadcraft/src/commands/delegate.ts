import type { z } from "zod";
import type { PluginAgentTool, PluginCommand } from "@infinite-canvas/plugin-sdk";
import { cadType } from "../nodes/drawing";
import { delegateCad } from "../agent/session";
import { cadDelegate } from "../api/delegate";

export const cadDelegateCommand: PluginCommand<z.infer<typeof cadDelegate.input>, z.infer<typeof cadDelegate.output>> = {
    command: cadDelegate,
    title: "委派 CAD 子 Agent",
    async run({ nodeId, prompt }, { canvas, signal }) {
        if (!canvas?.getNodes().some(node => node.id === nodeId && node.type === cadType)) throw new Error("请选择当前画布中的 CADCraft 节点");
        return delegateCad(nodeId, prompt, canvas.scope, signal);
    },
};
export const cadDelegateTool: PluginAgentTool = {
    command: cadDelegate,
    description: "在当前画布中打开指定 CADCraft 节点，并将图纸分析或绘图任务委派给 CAD 专属 Agent。它可以多次读取草稿、查看节点参考连线，并根据工具结果继续处理。修改、保存和导出按批在 CAD 面板等待用户批准。返回答复、审批结果和完成的动作数量。",
};
