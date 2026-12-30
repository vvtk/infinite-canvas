import assert from "node:assert/strict";
import { test } from "node:test";
import { attachmentDraftKey, attachmentImageReferences, readAttachmentImage, savedAttachments, upstreamAttachments, type ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { snapshotAttachments } from "../src/agent/attachments";

test("CAD 上游节点切换主结果后，历史仍保留原文件、媒体类型和独立 ID", () => {
    const node = (id: string, type: string, title: string, metadata: ReadonlyCanvasNode["metadata"]) => ({ id, type, title, metadata } as ReadonlyCanvasNode);
    const sound = node("sound", "audio", "sample.wav", {
        primaryMediaId: "selected",
        mediaResults: [{ id: "old", storageKey: "audio:old" }, { id: "selected", content: "https://example.test/sample.wav" }],
    });
    const model = node("model", "sketchup-viewer:model", "建筑预览", {
        mediaKind: "image", storageKey: "images/preview.png", sketchupView: { slot: "source", name: "building.glb" },
        attachments: [{ slot: "source", storageKey: "models/building.glb" }],
    });
    const drawing = node("cad", "cadcraft:drawing", "图纸预览", {
        mediaKind: "image", storageKey: "images/cad.png", cadSlot: "drawing", cadName: "plan.dxf",
        attachments: [{ slot: "drawing", storageKey: "files/plan.dxf" }],
    });
    const draft = upstreamAttachments([sound, model, drawing]);
    const sent = savedAttachments(JSON.parse(JSON.stringify({ attachments: snapshotAttachments("sent", draft) })));
    const next = upstreamAttachments([{ ...sound, metadata: { ...sound.metadata, primaryMediaId: "old" } }]);
    assert.notEqual(attachmentDraftKey(draft[0]), attachmentDraftKey(next[0]));
    assert.notEqual(sent[0].id, snapshotAttachments("later", next)[0].id);
    assert.deepEqual(sent.map(({ id, name, mimeType, storageKey, url }) => [id, name, mimeType, storageKey ?? url]), [
        ["sent:1", "sample.wav", "audio/*", "https://example.test/sample.wav"],
        ["sent:2", "building.glb", "model/gltf-binary", "models/building.glb"],
        ["sent:3", "plan.dxf", "application/dxf", "files/plan.dxf"],
    ]);
    assert.deepEqual(attachmentImageReferences(sent), []);
});

test("CAD 已发送的旧参考图使用原存储键读取缩略图", async () => {
    const attachments = savedAttachments({ images: [{ name: "reference.png", storageKey: "images/reference.png" }] });
    assert.deepEqual(attachmentImageReferences(attachments), [{ storageKey: "images/reference.png" }]);
    const preview = new Blob(["thumbnail"], { type: "image/png" });
    assert.equal(await readAttachmentImage(attachments[0], {
        async preview(key) { assert.equal(key, "images/reference.png"); return preview; },
        async read() { assert.fail("命中缓存时不读取原图"); },
    }, async () => assert.fail("参考图存放在宿主图片存储"), new AbortController().signal), preview);
});

test("CAD 文档引用保持发送前的附件 ID，不按回合重新编号", () => {
    const doc = { id: "selected", source: "upload" as const, name: "预算.xls", storageKey: "file:selected", mimeType: "application/vnd.ms-excel" };
    assert.equal(snapshotAttachments("turn", [doc])[0].id, doc.id);
});
