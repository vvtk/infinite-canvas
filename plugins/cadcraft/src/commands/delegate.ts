import type { NodeAgentInput, NodeAgentResult, PluginAgentTool, PluginCommand } from "@infinite-canvas/plugin-sdk";
import { cadType } from "../nodes/drawing";
import { cadDelegate } from "../api/delegate";

export const cadDelegateCommand: PluginCommand<NodeAgentInput, NodeAgentResult & { nodeId: string }> = {
    command: cadDelegate,
    title: "委派 CAD 子 Agent",
    async run(input, { canvas, signal }) {
        const { nodeId } = input;
        if (!canvas?.getNodes().some(node => node.id === nodeId && node.type === cadType)) {
            return { nodeId, status: "failed", summary: "当前画布找不到目标 CAD 节点，请重新读取画布。" };
        }
        return { ...await canvas.runNodeAgent(input, signal), nodeId };
    },
};
export const cadDelegateTool: PluginAgentTool = {
    command: cadDelegate,
    description: `在真实 ${cadType} 节点后台委派 CAD 子 Agent，绘制、编辑、校核、保存 DXF 或截图。通过校验后默认保存原件及预览。传 nodeId 和完整任务 prompt。仅在原节点继续暂停任务或重试交付时传 resume=true。等待回执，只有 saved 表示本次已保存。`,
};
