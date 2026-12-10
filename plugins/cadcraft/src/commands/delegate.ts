import type { z } from "zod";
import type { PluginAgentTool, PluginCommand } from "@infinite-canvas/plugin-sdk";
import { cadType } from "../nodes/drawing";
import { delegateCad } from "../agent/session";
import { cadDelegate } from "../api/delegate";

export const cadDelegateCommand: PluginCommand<z.infer<typeof cadDelegate.input>, z.infer<typeof cadDelegate.output>> = {
    command: cadDelegate,
    title: "委派 CAD 子 Agent",
    async run({ nodeId, prompt }, { canvas, signal }) {
        if (!canvas?.getNodes().some(node => node.id === nodeId && node.type === cadType)) throw new Error("请选择当前画布中的 CAD 节点");
        return delegateCad(nodeId, prompt, canvas.scope, signal);
    },
};
export const cadDelegateTool: PluginAgentTool = {
    command: cadDelegate,
    description: "在当前画布中打开指定 CAD 节点，并将图纸分析、绘图或视图截图任务委派给 CAD 专属 Agent。它根据当前图纸和节点参考生成或修改 DXF，也能平移、缩放、定位局部并将当前视图截图为带连线的画布图片节点。新建图纸通过校验后直接打开，明确要求时同时保存到节点。修改默认打开为未保存草稿，也可按明确要求保存或下载。返回摘要和实际交付结果。",
};
