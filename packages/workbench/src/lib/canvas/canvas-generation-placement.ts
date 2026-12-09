import { useCanvasPreferencesStore } from "@workbench/stores/use-canvas-preferences-store";
import { getNodeDefinition } from "@workbench/lib/canvas/node-registry";
import { CanvasNodeType, type CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";

export const GENERATION_PANEL_WIDTH = 400;
const LEGACY_PLUGIN_PANEL_WIDTH = 600;

export function generationPanelWidth(nodeType: CanvasNodeData["type"]) {
    if (getNodeDefinition(nodeType)?.inlinePanel) return GENERATION_PANEL_WIDTH;
    switch (nodeType) {
        case CanvasNodeType.Image:
        case CanvasNodeType.Text:
        case CanvasNodeType.Video:
        case CanvasNodeType.Audio:
            return GENERATION_PANEL_WIDTH;
        default:
            return LEGACY_PLUGIN_PANEL_WIDTH;
    }
}
// Includes top padding for the panel and space for its controls.
const PANEL_HEIGHT_RESERVE = 384;
const COMPACT_PROMPT_PANEL_HEIGHT_RESERVE = 416;
const GAP = 24;

type PanelSize = { width: number; height: number };
type Rect = { left: number; top: number; right: number; bottom: number };

export type GenerationPlacement = { panelSize: (node: CanvasNodeData) => PanelSize | undefined };

export function isGenerationPanelPinned(node: CanvasNodeData, alwaysShowPanels: boolean) {
    if (node.type === CanvasNodeType.Config) return Boolean(node.metadata?.panelPinned);
    const definition = getNodeDefinition(node.type);
    if (definition?.inlinePanel) return Boolean(node.metadata?.panelPinned);
    return Boolean(definition?.useBuiltinPanel && (node.metadata?.panelPinned ?? alwaysShowPanels));
}

export function readGenerationPanelSizes(container: HTMLElement | null, scale: number) {
    const sizes = new Map<string, PanelSize>();
    container?.querySelectorAll<HTMLElement>("[data-node-panel]").forEach((panel) => {
        const id = panel.dataset.nodePanel;
        const { width, height } = panel.getBoundingClientRect();
        if (id && width > 0 && height > 0) sizes.set(id, { width: width / scale, height: height / scale });
    });
    return sizes;
}

export function usesCompactPromptPanel(nodeType: CanvasNodeData["type"]) {
    return nodeType === CanvasNodeType.Text
        || nodeType === CanvasNodeType.Image
        || nodeType === CanvasNodeType.Video
        || nodeType === CanvasNodeType.Audio;
}

export function reservedGenerationPanel(nodeType: CanvasNodeData["type"]): PanelSize {
    return {
        width: generationPanelWidth(nodeType),
        height: usesCompactPromptPanel(nodeType) ? COMPACT_PROMPT_PANEL_HEIGHT_RESERVE : PANEL_HEIGHT_RESERVE,
    };
}

function occupiedRects(node: CanvasNodeData, placement: GenerationPlacement): Rect[] {
    const { x, y } = node.position;
    const { width, height } = node;
    const body = { left: x, top: y, right: x + width, bottom: y + height };
    const panel = placement.panelSize(node);
    if (!panel) return [body];
    const left = x + (width - panel.width) / 2;
    return [body, { left, top: body.bottom, right: left + panel.width, bottom: body.bottom + panel.height }];
}

export function placeGeneratedNode(node: CanvasNodeData, existing: readonly CanvasNodeData[], placement: GenerationPlacement, direction: "right" | "down" = "right"): CanvasNodeData {
    const moving = occupiedRects(node, placement);
    const horizontal = direction === "right";
    const blocked: { start: number; end: number }[] = [];
    // Each pair forbids an interval of offsets along the chosen axis. Skip whole intervals instead of stepping across the canvas.
    for (const other of existing) {
        if (other.id === node.id) continue;
        for (const obstacle of occupiedRects(other, placement)) {
            for (const rect of moving) {
                if (horizontal ? rect.bottom + GAP <= obstacle.top || rect.top >= obstacle.bottom + GAP : rect.right + GAP <= obstacle.left || rect.left >= obstacle.right + GAP) continue;
                const start = (horizontal ? obstacle.left - rect.right : obstacle.top - rect.bottom) - GAP;
                const end = (horizontal ? obstacle.right - rect.left : obstacle.bottom - rect.top) + GAP;
                if (end > 0) blocked.push({ start, end });
            }
        }
    }
    blocked.sort((a, b) => a.start - b.start);
    let offset = 0;
    for (const { start, end } of blocked) {
        if (start >= offset) break;
        offset = Math.max(offset, end);
    }
    const position = { x: node.position.x + (horizontal ? offset : 0), y: node.position.y + (horizontal ? 0 : offset) };
    return { ...node, position };
}


export function readGenerationPlacement(container: HTMLElement | null, scale: number, openNodeId?: string): GenerationPlacement {
    const sizes = readGenerationPanelSizes(container, scale);
    return { panelSize: (node) => {
        const definition = getNodeDefinition(node.type);
        if (definition?.hidePanel || definition?.panelPresentation === "fullscreen" || node.type === CanvasNodeType.Group) return undefined;
        if (sizes.has(node.id)) return sizes.get(node.id);
        if (!isGenerationPanelPinned(node, useCanvasPreferencesStore.getState().alwaysShowPanels) && node.id !== openNodeId) return undefined;
        if (node.type === CanvasNodeType.Config) return { width: node.width, height: 264 };
        if (!definition?.useBuiltinPanel) return undefined;
        return reservedGenerationPanel(node.type);
    } };
}
