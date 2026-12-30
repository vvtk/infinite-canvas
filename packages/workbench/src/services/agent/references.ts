import type { AgentCommandControls } from "@infinite-canvas/plugin-sdk";
import { referencesIn } from "@infinite-canvas/shared/agent-references";
import type { AgentSessionBinding } from "@infinite-canvas/shared/agent-runtime";
import { toast } from "sonner";
import { getTextAgentSettings, useConfigStore } from "@workbench/stores/use-config-store";
import { loadProjects, ownerOf, useCreativeProjects } from "@workbench/stores/use-creative-project-store";
import type { AgentRun } from "@workbench/stores/use-agent-runs";
import { toolLabels } from "@workbench/lib/agent/tool-labels";
import { projectTools } from "@workbench/lib/agent/project-tools";
import { resolveSkills } from "./skills";
import { artifactTools } from "./artifacts";

export type ReferenceScope = Pick<AgentCommandControls, "groupId" | "node" | "model"> & { canvasId?: string; projectId?: string; cad?: boolean; sketchup?: boolean };
export async function availableTools(scope: ReferenceScope, signal: AbortSignal, text = "/") {
    const { canvasId, node, model, groupId, projectId } = scope;
    const project = useCreativeProjects.getState().projects.find(item => item.id === projectId);
    const { tools } = await projectTools(project, undefined, { agent: "" }, text, signal);
    const delivery = artifactTools({ threadId: "", canvasId }, "", signal, [], () => {});
    const scenario = node ? Object.fromEntries(Object.entries(node.descriptions).map(([key, description]) => [key, { description }]))
        : canvasId ? await (await import("@workbench/lib/agent/canvas-tools")).createCanvasTools(canvasId, signal)
        : (await import("@workbench/pages/create/create-agent-tools")).createCreateAgentTools([], async () => false, [], "", project && (() => project)).tools;
    const entries: Record<string, { description?: string }> = { ...scenario, ...tools, ...delivery.tools };
    if (scope.cad || scope.sketchup) {
        const { descriptions, cadSupportTools } = await import("@workbench/pages/create/cad-tools");
        for (const name of Object.keys(entries)) if (!Object.hasOwn(tools, name) && !cadSupportTools.includes(name)) delete entries[name];
        const ops = scope.sketchup ? (await import("@workbench/pages/create/sketchup-tools")).sketchupDescriptions : descriptions;
        for (const [op, description] of Object.entries(ops)) entries[`${scope.sketchup ? "sketchup" : "autocad"}_${op}`] = { description };
    }
    if (groupId === undefined && model && getTextAgentSettings(useConfigStore.getState().config, model)?.webSearch) {
        entries.web_search = { description: "搜索公开网页以查证时效性信息或获取外部资料。" };
    }
    return Object.entries(entries).map(([id, tool]) => ({
        id, label: node?.labels[id] ?? toolLabels[id] ?? id, detail: tool.description,
        source: id.startsWith("plugin_") ? "插件" : Object.hasOwn(tools, id) ? "项目" : !Object.hasOwn(scenario, id) ? "内置"
            : node ? id.startsWith("cad_") ? "CAD" : "SketchUp" : canvasId ? "画布" : "内置",
    }));
}

// A run, not the foreground editor, owns the resolved selection. Never persist this map.
export const preparedReferences = new WeakMap<AgentRun, { tools: string[]; skillIds?: string[]; context: string; groupId?: string; projectId?: string }>();
export async function prepareReferences(run: AgentRun, text: string, scope: ReferenceScope) {
    const refs = referencesIn(text);
    if (!refs.length) return true;
    const signal = run.controller.signal;
    try {
        await loadProjects();
        const projectId = ownerOf(run.projectId ? `canvas:${run.projectId}` : `session:${run.threadId}`)?.id;
        const tools = [...new Set(refs.filter(r => r.kind === "tool").map(r => r.id))];
        if (tools.length) {
            const available = await availableTools({ ...scope, projectId }, signal, text);
            const missing = tools.find(id => !available.some(tool => tool.id === id));
            if (missing) {
                toast.error(`工具「${refs.find(r => r.id === missing)?.label}」已不可用，请删除引用或重新选择。`);
                return false;
            }
        }
        const skills = await resolveSkills(refs, projectId, scope.groupId, signal, await run.permission === "full");
        if (!skills) return false;
        signal.throwIfAborted();
        const intent = tools.length ? `本轮请使用以下工具：${tools.join("、")}。缺少参数请询问，权限审批由工作台处理，不另行询问。` : "";
        const context = [intent, ...skills.parts].filter(Boolean).join("\n\n");
        preparedReferences.set(run, { tools, context, skillIds: skills.skillIds, groupId: scope.groupId, projectId });
        return true;
    } catch {
        if (!signal.aborted) toast.error("引用不可用，请检查后重新选择。草稿已保留。");
        return false;
    }
}
export function referenceScope(binding: AgentSessionBinding, canvasId?: string): ReferenceScope {
    return binding.engineId === "codex" ? { canvasId, groupId: binding.groupId } : { canvasId, model: binding.textModel ?? useConfigStore.getState().config.textModel };
}
