import type { ArtifactScope } from "@infinite-canvas/shared/agent-artifact";

export function sketchupImageSource(scope: ArtifactScope | undefined, canvasId: string, nodes: readonly { id: string; type: string }[]) {
    if (scope?.pluginId !== "sketchup-viewer") return;
    if (scope.canvasId !== canvasId || !scope.nodeId || !nodes.some(node => node.id === scope.nodeId && node.type === "sketchup-viewer:model")) {
        throw Error("SKETCHUP_SOURCE_INVALID");
    }
    return scope.nodeId;
}
