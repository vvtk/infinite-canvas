import assert from "node:assert/strict";
import { test } from "node:test";
import { disconnectAgentAttachment, savedAttachments, upstreamAttachments } from "../src/agent-attachments";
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
        const removal = disconnectAgentAttachment(ctx, file.id).then(() => { completed = true; });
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
    await assert.rejects(disconnectAgentAttachment(ctx, "source"), error => error === failure);
    assert.equal(edges.length, 1);
});

test("移除组内附件断开当前目标的组引用和重复直连，保留组与成员", async () => {
    const group = { id: "group", type: "group" } as ReadonlyCanvasNode;
    const image = { id: "image", type: "image", metadata: { groupId: group.id } } as ReadonlyCanvasNode;
    const nodes = [group, image];
    const edges = [
        { id: "group-input", fromNodeId: group.id, toNodeId: "target" },
        { id: "direct-input", fromNodeId: image.id, toNodeId: "target" },
        { id: "other-target", fromNodeId: group.id, toNodeId: "other" },
    ];
    await disconnectAgentAttachment({
        node: { id: "target" } as ReadonlyCanvasNode,
        getNode: id => nodes.find(node => node.id === id) ?? null,
        getConnections: () => edges,
        async transact(ops) {
            assert.deepEqual(ops, [{ type: "delete_connections", ids: ["group-input", "direct-input"] }]);
            return {} as Awaited<ReturnType<CanvasNodeContext["transact"]>>;
        },
    }, image.id);
    assert.equal(nodes.length, 2);
    assert.equal(image.metadata?.groupId, group.id);
});
