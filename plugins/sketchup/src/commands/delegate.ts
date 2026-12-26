import { defineNodeAgentCommand, nativeNodeTypes, type NodeAgentInput, type NodeAgentResult, type PluginCommand, type PluginAgentTool } from "@infinite-canvas/plugin-sdk";

const command = defineNodeAgentCommand("sketchup:delegate", true);
export const delegate: PluginCommand<NodeAgentInput, NodeAgentResult & { nodeId: string }> = {
    command, title: "委派原生 SketchUp Agent",
    async run(input, { canvas, signal }) {
        const { nodeId } = input;
        if (!canvas?.getNodes().some(node => node.id === nodeId && node.type === nativeNodeTypes.sketchup)) {
            return { nodeId, status: "failed", summary: "找不到指定的原生 SketchUp 节点。" };
        }
        return { ...await canvas.runNodeAgent(input, signal), nodeId };
    },
};
export const delegateTool: PluginAgentTool = {
    command, description: `仅委派 ${nativeNodeTypes.sketchup} 节点，在本机 SketchUp 操作工作副本。传 nodeId 和完整 prompt，纯咨询不启动软件；未绑定默认 source=auto 复制当前文件，无文件建空白，检查或修改现有文件传 existing=true；明确新建传 blank，另选传 pick。修改后保存 SKP 附件并尝试更新视口，仅 saved 可继续下游。`,
};
