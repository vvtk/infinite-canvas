import type { CanvasConnection, CanvasNodeData } from "./schema/canvas.js";

type ReferenceNode = Pick<CanvasNodeData, "id" | "type"> & { metadata?: { readonly groupId?: string } };
type ReferenceConnection = Pick<CanvasConnection, "fromNodeId" | "toNodeId"> & { excludedNodeIds?: readonly string[] };

export function getCanvasReferenceNodes<T extends ReferenceNode>(upstream: readonly T[], nodes: readonly T[], nodeId: string, connections: readonly ReferenceConnection[] = []): T[] {
    const materials = upstream.flatMap(node => {
        if (node.type !== "group") return [node];
        const excluded = new Set(connections.find(edge => edge.fromNodeId === node.id && edge.toNodeId === nodeId)?.excludedNodeIds);
        return nodes.filter(child => child.metadata?.groupId === node.id && !excluded.has(child.id));
    });
    return [...new Map(materials.filter(node => node.id !== nodeId).map(node => [node.id, node])).values()];
}
