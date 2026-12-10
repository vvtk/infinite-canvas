import type { CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import { STANDARD_NODE_SIZE } from "@infinite-canvas/shared/canvas/schema/node-specs";

export function nodeContentScale(width: number, height: number) {
    return Math.min(width / STANDARD_NODE_SIZE.width, height / STANDARD_NODE_SIZE.height);
}

export function resizeMediaFrame(node: CanvasNodeData, size: { width: number; height: number }) {
    if (node.metadata?.keepMediaFrame) return { width: node.width, height: node.height, position: node.position };
    return { ...size, position: { x: node.position.x + (node.width - size.width) / 2, y: node.position.y + (node.height - size.height) / 2 } };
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
