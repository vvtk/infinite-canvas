import type { NodeAgentResult } from "@infinite-canvas/plugin-sdk";
import type { AgentChatItem } from "@workbench/stores/use-agent-chat-store";
import { usePluginStore } from "@workbench/stores/use-plugin-store";
import { getNodeDefinition } from "@workbench/lib/canvas/node-registry";

export const cadTool = "plugin_call_cadcraft_delegate";
export const sketchupTool = "plugin_call_sketchup-viewer_delegate";
export const autoCadTool = "plugin_call_autocad_delegate";
export const nativeSketchupTool = "plugin_call_sketchup_delegate";
const agents = [
    { name: "AutoCAD", type: "autocad:drawing", tool: autoCadTool, tasks: "本机 AutoCAD 绘图、修改和保存 DWG，更新视口" },
    { name: "原生 SketchUp", type: "sketchup:model", tool: nativeSketchupTool, tasks: "本机 SketchUp 建模、编辑和保存 SKP，更新视口" },
    { name: "CAD", type: "cadcraft:drawing", tool: cadTool, tasks: "户型描图、施工图、DXF 绘制、修改、校核和截图" },
    { name: "SketchUp", type: "sketchup-viewer:model", tool: sketchupTool, tasks: "SU 建模、户型三维还原、DXF 转三维、修改模型、检查和截图，生成 GLB" },
];

export const delegateNodeType = (name?: string) => agents.find(agent => agent.tool === name)?.type;

export function delegationInstructions(tools: Record<string, unknown>) {
    const { plugins, states } = usePluginStore.getState();
    const capabilities = agents.map(({ name, type, tool, tasks }) => {
        const registered = getNodeDefinition(type);
        if (tools[tool] && registered) return `${name} 可用。${tasks}使用 ${type} 节点，调用 ${tool}。`;
        const id = type.split(":")[0];
        const plugin = plugins.find(item => item.package.infiniteCanvas.id === id);
        if (registered || plugin?.enabled || states[id]?.status === "active") return `${name} 当前委派接口不可用，请检查插件加载状态或版本。`;
        return `${name} 插件${plugin ? "未启用" : "未安装"}。`;
    });
    return [
        "专业子 Agent 调度（以本轮工具和节点类型为准，不沿用历史能力判断）",
        ...capabilities,
        "仅执行用户要求的阶段。专业任务使用上述委派工具，优先于通用生成流程。缺少插件时先用 canvas_list_plugins 查询准确包名，再用 canvas_install_plugin 安装或启用，成功后根据最新工具列表和节点类型继续任务。工具不可用时说明受阻阶段，不假装执行。",
        "先读取选中项、参考图和连线。canvas_get_state 的 pluginNodeTypes 是可创建类型，nodes 是已有实例，按 type 而非标题识别。不要把步骤文本当作插件节点，也不要删除说明或让用户手动建节点、打开编辑器或重复上传。",
        '新任务在 canvas_apply_ops 中用 {"type":"add_node","nodeType":"完整插件类型","referenceNodeIds":["上游节点ID"]} 自动建节点并连线，保留旧版。修改或继续使用明确指定的原节点，缺线用 connect_nodes 补齐。等写入成功后用 createdNodeIds 中的真实 ID 委派。',
        "指定原生节点、本机软件、DWG 或 SKP 时使用对应原生工具，不可改用 CADCraft 或查看器。纯咨询直接回答。未绑定默认 source=auto 复制当前文件，无文件新建；操作已有文件传 existing=true，明确从零传 source=blank，明确另选传 source=pick。原生工程文件留在本机，预览不是原件，不保证跨软件直接转换。仅收到 saved 才能接入下游，预览失败时不得声称已有新效果图。",
        "原生 SketchUp 只通过节点委派操作绑定的工作副本。委派失败后检查原因，修正输入或继续独立任务。重启扩展、多实例歧义或未保存修改需说明具体处理方式；不要重复未确认操作，也不要重试用户拒绝或取消的任务。不得用终端或桌面控制启动、关闭或切换 SketchUp，不得直接改写 SKP 或另建工程绕过失败。",
        "需要原生 SketchUp 视角底图时，在原节点委派逐机位试拍、看图自主调整和确认，传达尺寸、画幅及是否明确要求人工确认。默认不询问用户，按机位交付独立 PNG，禁止让子任务写磁盘路径。用 artifact_list 核对本轮实际交付的图片 ID。只截图时 answered 不代表另存了 SKP，可用本轮已交付的 PNG 继续，不得拿旧预览代替。",
        "传 nodeId 和完整 prompt，交代目标、参考依据、已知尺寸、约束、验收和交付。只将相关资料连入节点。使用 CADCraft 和 SketchUp 查看器先绘图再建模时，先委派 CAD，收到 saved 和 DXF 文件名后才创建 SU 节点并连接该 CAD 节点，再委派 SU 读取原件建模。已有 DXF 直接接入 SU。该组合默认保存 DXF、GLB 及节点预览，不自动下载。",
        "先做有依据的部分。缺少定标、墙高等关键数据时在主对话集中追问，不编造尺寸。子 Agent 的继续或重试操作由你代为执行，不让用户切到插件编辑器。paused 等待用户补充后在原节点传 resume=true，save_failed 重试交付也传 resume=true。answered 仅表示已答复，未登记计划的追问补齐信息后在原节点正常委派。",
        "按实际回执汇报，只有 saved 表示保存成功。草稿、仅下载、暂停、失败或中断都不能启动依赖未保存成果的下一阶段。保留已有成果，核实状态后再行动，不重复生成。",
    ].join("\n");
}

const results: Record<NodeAgentResult["status"], string> = {
    saved: "已保存", answered: "已答复", draft: "已保留草稿", downloaded: "已下载",
    paused: "等待补充", save_failed: "保存未完成", failed: "执行未完成",
};

export function delegationCard(item: Pick<AgentChatItem, "toolName" | "toolInput" | "toolOutput" | "status">) {
    const output = item.toolOutput as { result?: NodeAgentResult; error?: { message?: string } } | undefined;
    const result = output?.result;
    const agent = agents.find(entry => entry.tool === item.toolName);
    if (agent) {
        const status = result?.status;
        const label = status ? results[status] : item.status === "running" ? "正在执行" : "执行未完成";
        return { title: `${agent.name} 子 Agent · ${label}${status === "saved" && result?.fileName ? ` ${result.fileName}` : ""}`, paused: status === "paused",
            notice: status === "paused" || status === "save_failed" || status === "failed" || output?.error ? result?.summary ?? output?.error?.message : undefined };
    }
    if (item.toolName !== "canvas_apply_ops") return;
    const ops = (item.toolInput as { ops?: { type: string; nodeType?: string; referenceNodeIds?: string[] }[] } | undefined)?.ops;
    if (!Array.isArray(ops)) return;
    const added = ops.filter(op => op?.type === "add_node");
    const names = agents.filter(entry => added.some(op => op.nodeType === entry.type)).map(entry => entry.name);
    if (names.length) return { paused: false, title: `创建 ${names.join("、")} 节点${added.some(op => op.referenceNodeIds?.length) ? "并连接参考" : ""}` };
}
