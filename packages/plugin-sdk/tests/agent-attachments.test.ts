import assert from "node:assert/strict";
import { test } from "node:test";
import { removeAgentReference, savedAttachments, upstreamAttachments } from "../src/agent-attachments";
import { getAgentReferenceNodes, buildAgentPromptSources, resolveAgentPrompt } from "../src/agent-prompt-references";
import { applyOps } from "@infinite-canvas/shared/canvas/ops/apply";
import { canvasGraphSchema } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { CanvasNodeContext, ReadonlyCanvasNode } from "../src/types";

for (const type of ["cadcraft:drawing", "sketchup-viewer:model"]) {
    test(`${type} 移除上游附件等待回执，保留文件、其他连线及历史`, async () => {
        const file = { id: "source", type: "file", title: "建筑", metadata: {
            attachments: [{ slot: "建筑.glb", storageKey: "model" }, { slot: "平面.dxf", storageKey: "drawing" }],
        } } as ReadonlyCanvasNode;
        const history = { attachments: upstreamAttachments([file]) };
        let edges = [
            { id: "input", fromNodeId: file.id, toNodeId: "target" },
            { id: "other", fromNodeId: file.id, toNodeId: "other-target" },
            { id: "output", fromNodeId: "target", toNodeId: "result" },
        ];
        let finish!: () => void;
        const receipt = new Promise<void>(resolve => { finish = resolve; });
        const ctx: Pick<CanvasNodeContext, "node" | "getNode" | "getConnections" | "transact"> = {
            node: { id: "target", type } as ReadonlyCanvasNode,
            getNode: id => id === file.id ? file : null,
            getConnections: () => edges,
            async transact(ops) {
                assert.deepEqual(ops, [{ type: "delete_connections", ids: ["input"] }]);
                await receipt;
                edges = edges.filter(edge => edge.id !== "input");
                return {} as Awaited<ReturnType<CanvasNodeContext["transact"]>>;
            },
        };
        let completed = false;
        const removal = removeAgentReference(ctx, file.id).then(() => { completed = true; });
        await Promise.resolve();
        assert.equal(completed, false);
        assert.equal(edges.length, 3);
        finish();
        await removal;
        assert.equal(completed, true);
        assert.deepEqual(edges.map(edge => edge.id), ["other", "output"]);
        assert.equal(file.metadata?.attachments?.length, 2);
        assert.deepEqual(savedAttachments(history).map(item => item.storageKey), ["model", "drawing"]);
    });
}

test("附件断线失败向调用方保留原始错误，不伪报成功", async () => {
    const failure = new Error("无法保存画布");
    const edges = [{ id: "input", fromNodeId: "source", toNodeId: "target" }];
    const ctx = { node: { id: "target" }, getNode: () => null, getConnections: () => edges,
        async transact() { throw failure; },
    } as unknown as Pick<CanvasNodeContext, "node" | "getNode" | "getConnections" | "transact">;
    await assert.rejects(removeAgentReference(ctx, "source"), error => error === failure);
    assert.equal(edges.length, 1);
});

test("排除组内一项保留组连线与其他成员，草稿、整组 @、持久化与其他目标使用同一规则", async () => {
    const node = (id: string, type: string, metadata = {}) => ({ id, type, title: id, position: { x: 0, y: 0 }, width: 400, height: 282, metadata });
    const group = node("group", "group");
    const image = node("image", "image", { groupId: group.id, storageKey: "image:removed" });
    const kept = node("kept", "image", { groupId: group.id, storageKey: "image:kept" });
    const target = node("target", "cadcraft:drawing");
    const other = node("other", "sketchup-viewer:model");
    const before = { nodes: [group, image, kept, target, other], connections: [
        { id: "group-input", fromNodeId: group.id, toNodeId: "target" },
        { id: "direct-input", fromNodeId: image.id, toNodeId: "target" },
        { id: "other-target", fromNodeId: group.id, toNodeId: "other" },
    ] };
    let graph = before;
    await removeAgentReference({
        node: target,
        getNode: id => graph.nodes.find(node => node.id === id) ?? null,
        getConnections: () => graph.connections,
        async transact(ops) {
            graph = applyOps(graph, ops);
            return {} as Awaited<ReturnType<CanvasNodeContext["transact"]>>;
        },
    }, image.id);
    const saved = canvasGraphSchema.parse(JSON.parse(JSON.stringify(graph)));
    assert.equal(saved.connections.length, 2);
    assert.deepEqual(saved.connections.find(edge => edge.id === "group-input")?.excludedNodeIds, [image.id]);
    assert.deepEqual(saved.nodes, before.nodes);
    const materials = getAgentReferenceNodes([group], saved.nodes, target.id, saved.connections);
    assert.deepEqual(materials.map(node => node.id), [kept.id]);
    const sources = buildAgentPromptSources([group], saved.nodes, target.id, saved.connections);
    assert.equal(sources.has(image.id), false);
    const draft = resolveAgentPrompt(sources.get(group.id)!.token, sources, upstreamAttachments(materials), [], () => undefined);
    assert.deepEqual(draft.attachments.map(file => file.storageKey), ["image:kept"]);
    assert.deepEqual(getAgentReferenceNodes([group], saved.nodes, other.id, saved.connections).map(node => node.id), [image.id, kept.id]);
    assert.deepEqual(getAgentReferenceNodes([group], before.nodes, target.id, before.connections).map(node => node.id), [image.id, kept.id]);
    const restored = applyOps(saved, [{ type: "connect_nodes", connection: { id: "restore", fromNodeId: image.id, toNodeId: target.id } }]);
    assert.deepEqual(getAgentReferenceNodes([group, image], restored.nodes, target.id, restored.connections).map(node => node.id), [kept.id, image.id]);
});

test("原生 AutoCAD 与 SketchUp 节点同时输出预览和工程附件", () => {
    for (const [type, name, slot, key, mimeType] of [
        ["autocad:drawing", "平面图.dwg", "autocad-drawing", "dwg", "image/png"],
        ["sketchup:model", "模型.skp", "sketchup-model", "skp", "image/png"],
    ] as const) {
        const node = { id: type, type, title: type, metadata: {
            mediaKind: "image", storageKey: `${key}-preview`, mimeType,
            [type === "autocad:drawing" ? "autocadName" : "sketchupName"]: name,
            [type === "autocad:drawing" ? "autocadSlot" : "sketchupSlot"]: slot,
            attachments: [{ slot, storageKey: key }],
        } } as ReadonlyCanvasNode;
        const files = upstreamAttachments([node]);
        assert.deepEqual(files.map(file => [file.name, file.storageKey, file.mimeType]), [
            [name, key, type === "autocad:drawing" ? "application/acad" : "application/octet-stream"],
            [`${type}.png`, `${key}-preview`, "image/png"],
        ]);
    }
});

test("文档附件按扩展名识别、限制原件大小，不进入图片输入", async () => {
    const { agentCanvasAttachmentAccept, attachmentMimeType, attachmentImageReferences, validateDocument } = await import("../src/agent-attachments");
    for (const ext of ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv"]) {
        const name = `同名.${ext.toUpperCase()}`;
        assert.ok(agentCanvasAttachmentAccept.split(",").includes(`.${ext}`));
        const mimeType = validateDocument(name, 50 * 1024 * 1024);
        assert.equal(attachmentMimeType(name, "image/png"), mimeType);
        assert.deepEqual(attachmentImageReferences([{ id: ext, source: "upload", name, mimeType, storageKey: ext }]), []);
        assert.throws(() => validateDocument(name, 50 * 1024 * 1024 + 1), /50 MiB/);
    }
    assert.throws(() => validateDocument("../abc.pdf", 1));
    assert.throws(() => validateDocument("abc.xlsm", 1));
});

test("节点会话保留同名文档与已接收的补充，排除未确认、非文档和无原件附件", async () => {
    const { attachmentDocuments } = await import("../src/agent-attachments");
    const file = { id: "first", source: "upload" as const, name: "报价.xls", storageKey: "file:a", bytes: 12, mimeType: "application/vnd.ms-excel" };
    const node = { id: "n", type: "file", title: "改过标题", metadata: { bytes: 30, attachments: [{ slot: file.name, storageKey: "file:b" }] } } as ReadonlyCanvasNode;
    const docs = attachmentDocuments([{ attachments: [file, { ...file, name: "模型.skp" }], round: { supplements: [
        { documents: [{ ...file, id: "extra", storageKey: "file:c" }] }, { unconfirmed: true, documents: [{ ...file, id: "unknown" }] },
    ] } }], [...upstreamAttachments([node]), { ...file, id: "lost", storageKey: undefined }]);
    assert.deepEqual(docs.map(d => [d.id, d.storageKey, d.bytes]), [["first", "file:a", 12], ["extra", "file:c", 12], ["upstream:n:file:报价.xls", "file:b", 30]]);
});
