import assert from "node:assert/strict";
import { test } from "node:test";
import { formatAttachmentContext, historicalFileAttachments, resolveAttachment } from "./attachments";
import type { AgentAttachment, SketchupTurn } from "./history";

const drawing: AgentAttachment = { id: "upload:drawing", name: "cinema-seat-row.dxf", mimeType: "application/dxf", source: "upload", storageKey: "drawing-file" };
const upstream: AgentAttachment = { id: "upstream:node", name: "seats.glb", mimeType: "model/gltf-binary", source: "upstream", storageKey: "model-file", nodeId: "node" };

function sent(id: string, attachments: SketchupTurn["attachments"] = []): SketchupTurn {
    return { id, prompt: "查看附件", attachments };
}

test("SketchUp Agent 无附件追问仍可引用较早回合已发送的文件", () => {
    const image: AgentAttachment = { id: "upload:photo", name: "photo.png", mimeType: "image/png", source: "upload", storageKey: "image-file" };
    const turns = [sent("older", [drawing, image]), sent("previous", [upstream]), sent("text-only")];
    const files = historicalFileAttachments(turns, []);
    assert.deepEqual(files, [drawing, upstream]);
    assert.deepEqual(resolveAttachment(drawing.name, files), drawing);
    assert.deepEqual(resolveAttachment(upstream.id, files), upstream);
    assert.deepEqual(JSON.parse(formatAttachmentContext("本对话历史文件", files).split("：")[1])[0], {
        attachmentId: drawing.id, name: drawing.name, mimeType: drawing.mimeType, source: drawing.source,
    });
    assert.deepEqual(historicalFileAttachments([], []), []);
});

test("SketchUp Agent 优先使用本轮附件，重复发送的节点附件使用最新引用", () => {
    const replacement = { ...upstream, name: "seats.skp", storageKey: "updated-model" };
    const turns = [sent("first", [drawing, upstream]), sent("second", [replacement])];
    assert.deepEqual(historicalFileAttachments(turns, []), [drawing, replacement]);
    assert.deepEqual(historicalFileAttachments(turns, [upstream]), [drawing]);
});

test("SketchUp Agent 遇到重名附件时要求使用附件 ID", () => {
    const second = { ...drawing, id: "upload:second", storageKey: "second-file" };
    const attachments = [drawing, second];
    assert.throws(() => resolveAttachment(drawing.name, attachments), /多个.*附件.*附件 ID/);
    assert.deepEqual(resolveAttachment(second.id, attachments), second);
    assert.throws(() => resolveAttachment("missing.dxf", attachments), /当前对话中找不到附件/);
});
