import type { CanvasSnapshot } from "@infinite-canvas/plugin-sdk";
import type { ScopeBinding } from "@infinite-canvas/plugin-sdk/runtime";
import { CanvasNodeType } from "@infinite-canvas/shared/canvas/schema/canvas";
import { resolveVideoSettings } from "@workbench/hooks/use-video-settings";
import { useConfigStore } from "@workbench/stores/use-config-store";
import { buildGenerationConfig } from "./canvas-generation-helpers";
import { buildNodeMentionReferences } from "./canvas-resource-references";

/** 上传和画布选择共用计数，分组展开后按节点去重。 */
export function videoReferenceLimitMessage(snapshot: Pick<CanvasSnapshot, "nodes" | "connections">, nodeId: string, additionalImages: number, scope: ScopeBinding) {
    const node = snapshot.nodes.find(item => item.id === nodeId);
    if (!node || !(node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Config && node.metadata?.generationMode === "video")) return;
    const config = buildGenerationConfig(useConfigStore.getState().config, node, "video");
    const { maxImages } = resolveVideoSettings(config).settings;
    if (maxImages === undefined) return;
    const count = buildNodeMentionReferences(node, snapshot.nodes, snapshot.connections, scope)
        .filter(reference => reference.kind === "image").length + additionalImages;
    if (count > maxImages) return `此调用脚本最多支持 ${maxImages} 张参考图，当前选择共 ${count} 张，请先移除多余图片。`;
}
