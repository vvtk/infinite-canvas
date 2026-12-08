import assert from "node:assert/strict";
import { test } from "node:test";
import { formatAttachmentContext, historicalFileAttachments, readAttachmentImage, resolveAttachment, savedAttachments } from "./attachments";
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

test("SketchUp Agent 草稿与已发送图片用图片存储键读取缩略图", async () => {
    const image: AgentAttachment = { id: "upload:photo", name: "seat.png", mimeType: "image/png", source: "upload", storageKey: "plugin/seat.png", modelStorageKey: "images/seat.png" };
    const thumbnail = new Blob(["thumbnail"], { type: "image/png" });
    const signal = new AbortController().signal;
    const images = {
        async preview(key: string) { assert.equal(key, image.modelStorageKey); return thumbnail; },
        async read() { assert.fail("已有缩略图，无需读取图片"); },
    };
    const readFile = async () => assert.fail("已有缩略图，无需读取原图");
    assert.equal(await readAttachmentImage(image, images, readFile, signal), thumbnail);
    assert.equal(await readAttachmentImage(savedAttachments(sent("history", [image]))[0], images, readFile, signal), thumbnail);
    assert.equal(await readAttachmentImage(savedAttachments({ images: [{ name: image.name, storageKey: image.modelStorageKey! }] })[0], images, readFile, signal), thumbnail);
});

test("SketchUp Agent 图片预览缺失时可从上传原文件恢复缩略图", async () => {
    const signal = new AbortController().signal;
    const original = new Blob(["original"], { type: "image/png" });
    const images = {
        async preview() { return null; },
        async read() { throw new Error("图片缓存缺失"); },
    };
    const readFile = async (key: string) => { assert.equal(key, "plugin/seat.png"); return original; };
    const storageKey = "plugin/seat.png";
    const storedImage = new Blob(["stored image"], { type: "image/png" });
    const modelStorageKey = "images/seat.png";
    assert.equal(await readAttachmentImage({ storageKey, modelStorageKey }, { ...images, async read(key) {
        assert.equal(key, modelStorageKey);
        return storedImage;
    } }, async () => assert.fail("图片存储可读，无需读取上传原图"), signal), storedImage);
    assert.equal(await readAttachmentImage({ storageKey, modelStorageKey }, images, readFile, signal), original);
    assert.equal(await readAttachmentImage({ storageKey }, images, readFile, signal), original);
});

test("SketchUp Agent 缩略图读取中断后不会读取原图", async () => {
    const controller = new AbortController();
    const images = {
        async preview() { controller.abort(); return null; },
        async read() { assert.fail("读取已停止"); },
    };
    const readFile = async () => assert.fail("读取已停止");
    await assert.rejects(readAttachmentImage({ storageKey: "plugin/seat.png", modelStorageKey: "images/seat.png" }, images, readFile, controller.signal), { name: "AbortError" });
});
