import assert from "node:assert/strict";
import { test } from "node:test";
import type { CanvasNodeContext, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import type { CadRequest } from "../src/editor/bridge";
import { cadResource, cadType, readDrawing, saveDrawing } from "../src/nodes/drawing";

const bytes = Uint8Array.of(0, 1, 2, 255).buffer;
const signal = new AbortController().signal;

test("CAD 节点保存 DXF 与缩略图，替换时生成新附件槽位", async () => {
    let node = { type: cadType } as ReadonlyCanvasNode;
    const storage = new Map<string, Blob>();
    let previewCount = 0;
    const images = { async store(file) {
        assert.equal(file.type, "image/png");
        return { url: URL.createObjectURL(file), storageKey: `preview-${++previewCount}`, width: 10, height: 10, bytes: file.size, mimeType: file.type };
    } } as CanvasNodeContext["images"];
    const media = { async read(key) { return storage.get(key!)!; } } satisfies CanvasNodeContext["media"];
    const updateMetadata: CanvasNodeContext["updateMetadata"] = async (metadata, attachments) => {
        const files = attachments!.files.map(file => {
            assert.equal(file.file.type, "application/dxf");
            storage.set(file.key, file.file);
            return { slot: file.key, storageKey: file.key };
        });
        node = { ...node, metadata: { ...metadata, attachments: files } };
        return {} as Awaited<ReturnType<CanvasNodeContext["updateMetadata"]>>;
    };
    const request = (async () => ({ bytes })) as CadRequest;
    const ctx = { images, media, updateMetadata };
    assert.equal(await readDrawing(ctx, node, signal), null);
    await saveDrawing(ctx, request, { name: "原图.dxf", bytes }, signal);
    const first = cadResource.resolve(node)!;
    assert.equal(first.storageKey, "preview-1");
    assert.equal(first.attachment?.name, "原图.dxf");
    const edited = Uint8Array.of(3, 4).buffer;
    await saveDrawing(ctx, request, { name: "修改.dxf", bytes: edited }, signal);
    const second = cadResource.resolve(node)!;
    assert.notEqual(second.attachment?.storageKey, first.attachment?.storageKey);
    assert.equal(second.storageKey, "preview-2");
    assert.deepEqual(await readDrawing(ctx, node, signal), { name: "修改.dxf", bytes: edited });
    assert.deepEqual(await storage.get(first.attachment!.storageKey)!.arrayBuffer(), bytes);
    await assert.rejects(saveDrawing(ctx, async () => { throw new Error("截图失败"); }, { name: "失败.dxf", bytes }, signal), /截图失败/);
    assert.deepEqual(cadResource.resolve(node), second);
    await assert.rejects(saveDrawing({ ...ctx, async updateMetadata() { throw new Error("保存失败"); } }, request, { name: "失败.dxf", bytes }, signal), /保存失败/);
    assert.deepEqual(cadResource.resolve(node), second);
});
