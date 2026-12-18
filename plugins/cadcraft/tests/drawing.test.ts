import { stageImport, takeDrawingImport } from "../src/nodes/import-drawing";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CanvasNodeContext, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import type { CadRequest } from "../src/editor/bridge";
import { captureDrawing, cadResource, cadType, readDrawing, saveDrawing } from "../src/nodes/drawing";
import { canvasImportMedia } from "@infinite-canvas/plugin-sdk/builtin";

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

test("CAD 截图等待来源节点的写入回执，重复截图各自添加图片", async () => {
    const imported: string[] = [];
    let finish!: () => void;
    const committed = new Promise<void>(resolve => { finish = resolve; });
    const scope = { signal, projectId: "project" };
    const ctx = { node: { id: "cad-node" }, scope, commands: {
        async execute(command: unknown, input: { sourceNodeId: string; files: File[] }, options: { scope: unknown; signal: AbortSignal }) {
            assert.equal(command, canvasImportMedia);
            assert.equal(input.sourceNodeId, "cad-node");
            assert.equal(options.scope, scope);
            assert.equal(options.signal, signal);
            const file = input.files[0];
            assert.equal(file.type, "image/png");
            assert.deepEqual(await file.arrayBuffer(), bytes);
            imported.push(file.name);
            await committed;
        },
    } } as unknown as CanvasNodeContext;
    const request = (async (action) => {
        assert.deepEqual(action, { type: "capture-view" });
        return { bytes, width: 1200, height: 600 };
    }) as CadRequest;
    let completed = false;
    const capture = captureDrawing(ctx, request, "左侧区域.dxf", signal).then(result => { completed = true; return result; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(imported.length, 1);
    assert.equal(completed, false);
    finish();
    assert.deepEqual(await capture, { name: "左侧区域 · 截图.png", width: 1200, height: 600, status: "截图已添加到画布并连线" });
    await captureDrawing(ctx, request, "右侧区域", signal);
    assert.deepEqual(imported, ["左侧区域 · 截图.png", "右侧区域 · 截图.png"]);
    ctx.commands.execute = async () => { throw new Error("写入失败"); };
    await assert.rejects(captureDrawing(ctx, request, "失败", signal), /写入失败/);
});

test("CAD 截图失败、停止或图纸切换后不写入画布", async () => {
    const ctx = { node: { id: "cad-node" }, scope: { signal }, commands: {
        async execute() { assert.fail("失效截图不能写入画布"); },
    } } as unknown as CanvasNodeContext;
    await assert.rejects(captureDrawing(ctx, async () => { throw new Error("渲染失败"); }, "图纸", signal), /渲染失败/);
    const owner = new AbortController();
    const request = (async () => { owner.abort(new Error("已停止")); return { bytes }; }) as CadRequest;
    await assert.rejects(captureDrawing(ctx, request, "图纸", owner.signal), /已停止/);
    let current = true;
    await assert.rejects(captureDrawing(ctx, (async () => { current = false; return { bytes }; }) as CadRequest, "图纸", signal, active => {
        active.throwIfAborted();
        if (!current) throw new Error("图纸已切换");
    }), /图纸已切换/);
});

test("交付的 DXF 只供目标画布的新节点读取一次，退出后清理", () => {
    const controller = new AbortController();
    const file = new File(["v1"], "原件.dxf");
    const take = (projectId: string) => takeDrawingImport({ scope: { projectId }, node: { id: "new" } } as Parameters<typeof takeDrawingImport>[0]);
    stageImport("a", "new", file, controller.signal);
    assert.equal(take("b"), undefined);
    assert.equal(take("a"), file);
    assert.equal(take("a"), undefined);
    stageImport("a", "new", file, controller.signal);
    controller.abort();
    assert.equal(take("a"), undefined);
});
