import { GENERATION_PANEL_WIDTH } from "@/lib/canvas/canvas-generation-placement";
import type { CanvasNodeData } from "@/types/canvas";

export const MATCHED_NODE_SIZE = { width: GENERATION_PANEL_WIDTH, height: 282 };

export function nodeContentScale(width: number, height: number) {
    return Math.min(width / MATCHED_NODE_SIZE.width, height / MATCHED_NODE_SIZE.height);
}

export function resizeMediaFrame(node: CanvasNodeData, size: { width: number; height: number }, anchor: "center" | "top-left" = "center") {
    if (node.metadata?.keepMediaFrame || (node.width === size.width && node.height === size.height)) {
        return { width: node.width, height: node.height, position: node.position };
    }
    const position = anchor === "top-left" ? node.position : {
        x: node.position.x + (node.width - size.width) / 2,
        y: node.position.y + (node.height - size.height) / 2,
    };
    return { ...size, position };
}

export function fitNodeSize(width: number, height: number, maxWidth = 640, maxHeight = 640) {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const scale = Math.min(1, maxWidth / w, maxHeight / h);
    return { width: w * scale, height: h * scale };
}

export function nodeSizeFromRatio(size: string, baseWidth: number, baseHeight: number) {
    const match = size?.match(/^(\d+)(?:x|:)(\d+)/);
    if (!match) return null;
    const width = Number(match[1]);
    const height = Number(match[2]);
    const ratio = width / Math.max(1, height);
    if (ratio < 0.25 || ratio > 4) return { width: baseWidth, height: baseHeight };
    return ratio >= baseWidth / baseHeight ? { width: baseWidth, height: baseWidth / ratio } : { width: baseHeight * ratio, height: baseHeight };
}
