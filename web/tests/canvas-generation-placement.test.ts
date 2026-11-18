import { expect, test } from "bun:test";
import { placeGeneratedNode, readGenerationPanelSizes, settleGeneratedNode, showsGenerationPanel } from "../src/lib/canvas/canvas-generation-placement";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

const node = (id: string, x: number, y: number, width = 100, height = 100): CanvasNodeData => ({ id, type: CanvasNodeType.Image, title: id, position: { x, y }, width, height });
const noPanels = { panelSize: () => undefined };

test("puts a mask below its source panel and then skips an obstructing node", () => {
    const source = node("source", 0, 0);
    const obstacle = node("obstacle", 0, 424);
    const placement = { panelSize: (item: CanvasNodeData) => item.id === source.id ? { width: 600, height: 300 } : undefined };
    const mask = placeGeneratedNode(node("mask", 0, 196), [source, obstacle], placement, "down");
    expect(mask.position).toEqual({ x: 0, y: 548 });
    expect(source.position).toEqual({ x: 0, y: 0 });
});

test("reserves the new panel itself, then avoids the first result when placing a second one", () => {
    const existing = node("existing", 260, 130);
    const placement = { panelSize: (item: CanvasNodeData) => item.id !== existing.id ? { width: 300, height: 150 } : undefined };
    const first = placeGeneratedNode(node("first", 50, 0), [existing], placement);
    const second = placeGeneratedNode(node("second", 50, 0), [existing, first], placement);
    expect(first.position.x).toBe(484);
    expect(second.position.x).toBe(808);
});

test("keeps the first available slot even when there is a farther obstacle", () => {
    const obstacles = [node("near", 0, 0), node("far", 248, 0)];
    expect(placeGeneratedNode(node("result", 0, 0), obstacles, noPanels).position.x).toBe(124);
});

test("respects pin overrides, transient panels and nodes without a panel", () => {
    const image = node("image", 0, 0);
    const unpinned = { ...image, metadata: { panelPinned: false } };
    expect(showsGenerationPanel(image, true, null)).toBe(true);
    expect(showsGenerationPanel(unpinned, true, null)).toBe(false);
    expect(showsGenerationPanel(unpinned, true, image.id)).toBe(true);
    expect(showsGenerationPanel({ ...image, metadata: { panelPinned: true } }, false, null)).toBe(true);
    expect(showsGenerationPanel(image, true, image.id, true)).toBe(false);
    expect(showsGenerationPanel({ ...image, type: CanvasNodeType.Group }, true, image.id)).toBe(false);
});

test("reads the same panel footprint at both canvas zoom levels", () => {
    for (const scale of [0.47, 1]) {
        const container = { querySelectorAll: () => [{ dataset: { nodePanel: "source" }, getBoundingClientRect: () => ({ width: 600 * scale, height: 320 * scale }) }] } as unknown as HTMLElement;
        const measured = readGenerationPanelSizes(container, scale).get("source")!;
        expect(measured.width).toBeCloseTo(600);
        expect(measured.height).toBeCloseTo(320);
    }
});

test("rechecks a resized result only while it is at its automatic placement", () => {
    const obstacle = node("obstacle", 124, 0);
    const token = {};
    const pending = placeGeneratedNode(node("result", 0, 0), [obstacle], noPanels, "right", token);
    const result = { ...pending, width: 180, position: { x: -40, y: 0 } };
    expect(settleGeneratedNode(pending, result, [obstacle, pending], noPanels, token).position.x).toBe(248);
    expect(settleGeneratedNode(pending, { ...result, width: 60 }, [obstacle, pending], noPanels, token).position).toEqual(pending.position);
    const moved = { ...pending, position: { x: -200, y: 30 } };
    expect(settleGeneratedNode(moved, result, [obstacle, moved], noPanels, token).position).toEqual(moved.position);
    expect(settleGeneratedNode(pending, result, [obstacle, pending], noPanels)).toBe(result);
    expect(structuredClone(pending.position)).toEqual({ x: 0, y: 0 });
});
