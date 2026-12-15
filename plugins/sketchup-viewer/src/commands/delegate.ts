import type { AgentAttachment, ReadonlyCanvasNode, NodeAgentInput, NodeAgentResult, PluginAgentTool, PluginCommand } from "@infinite-canvas/plugin-sdk";
import { sketchupType } from "../nodes/model-resource";
import { sketchupDelegate } from "../api/delegate";

export function missingCadOriginal(upstream: readonly ReadonlyCanvasNode[], files: readonly AgentAttachment[]) {
    return upstream.some(node => node.type === "cadcraft:drawing" && !files.some(file =>
        file.nodeId === node.id && file.mimeType === "application/dxf" && file.storageKey &&
        node.metadata?.attachments?.some(item => item.slot === node.metadata?.cadSlot && item.storageKey === file.storageKey)));
}

export const sketchupDelegateCommand: PluginCommand<NodeAgentInput, NodeAgentResult & { nodeId: string }> = {
    command: sketchupDelegate,
    title: "委派 SketchUp 子 Agent",
    async run(input, { canvas, signal }) {
        const { nodeId } = input;
        if (!canvas?.getNodes().some(node => node.id === nodeId && node.type === sketchupType)) {
            return { nodeId, status: "failed", summary: "当前画布找不到目标 SketchUp 节点，请重新读取画布。" };
        }
        return { ...await canvas.runNodeAgent(input, signal), nodeId };
    },
};
export const sketchupDelegateTool: PluginAgentTool = {
    command: sketchupDelegate,
    description: `在真实 ${sketchupType} 节点后台委派 SketchUp 子 Agent，读取上游 DXF 原件、建模、修改材质、检查模型、调整视角或截图。建模验收后保存 GLB 和视角预览。传 nodeId 和完整任务 prompt。仅在原节点继续暂停任务或重试交付时传 resume=true。等待回执，只有 saved 表示本次已保存。`,
};
