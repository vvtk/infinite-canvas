import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { attachmentDraftKey, attachmentImageReferences, formatAttachmentContext, historicalFileAttachments, isFileAttachment, readAttachmentImage, resolveAttachment, savedAttachments, upstreamAttachments } from "@infinite-canvas/plugin-sdk";
import type { AgentAttachment } from "@infinite-canvas/plugin-sdk";
import { missingCadOriginal, sketchupDelegateCommand } from "../commands/delegate";
import type { SketchupTurn } from "./history";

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
    assert.equal(await readAttachmentImage({ source: "upload", storageKey, modelStorageKey }, { ...images, async read(key) {
        assert.equal(key, modelStorageKey);
        return storedImage;
    } }, async () => assert.fail("图片存储可读，无需读取上传原图"), signal), storedImage);
    assert.equal(await readAttachmentImage({ source: "upload", storageKey, modelStorageKey }, images, readFile, signal), original);
    assert.equal(await readAttachmentImage({ source: "upload", storageKey }, images, readFile, signal), original);
});

test("SketchUp Agent 缩略图读取中断后不会读取原图", async () => {
    const controller = new AbortController();
    const images = {
        async preview() { controller.abort(); return null; },
        async read() { assert.fail("读取已停止"); },
    };
    const readFile = async () => assert.fail("读取已停止");
    await assert.rejects(readAttachmentImage({ source: "upload", storageKey: "plugin/seat.png", modelStorageKey: "images/seat.png" }, images, readFile, controller.signal), { name: "AbortError" });
});

function node(id: string, type: string, title: string, metadata: ReadonlyCanvasNode["metadata"]): ReadonlyCanvasNode {
    return { id, type, title, metadata, position: { x: 0, y: 0 }, width: 100, height: 100 };
}

test("SketchUp Agent 识别上游图片、视频、音频主结果和文件附件", () => {
    const photo = node("photo", "image", "seat.png", {
        storageKey: "image:old",
        primaryImageId: "selected",
        images: [
            { id: "old", status: "success", content: "", storageKey: "image:old", naturalWidth: 10, naturalHeight: 10, bytes: 12, mimeType: "image/png" },
            { id: "selected", status: "success", content: "", storageKey: "image:selected", naturalWidth: 10, naturalHeight: 10, bytes: 12, mimeType: "image/png" },
        ],
    });
    const clip = node("clip", "video", "walk.mp4", {
        primaryMediaId: "selected",
        mediaResults: [{ id: "old", storageKey: "video:old" }, { id: "selected", content: "https://example.test/walk.mp4", mimeType: "video/mp4" }],
    });
    const audio = node("sound", "audio", "sample.wav", { storageKey: "audio:sample" });
    const notes = node("notes", "custom:files", "参考文件", { attachments: [{ slot: "notes.pdf", storageKey: "file:notes" }] });
    const empty = node("empty", "image", "空图片", { status: "loading" });
    const attachments = upstreamAttachments([photo, clip, audio, notes, empty]);
    assert.deepEqual(attachments.map(({ name, mimeType, storageKey, url }) => [name, mimeType, storageKey ?? url]), [
        ["seat.png", "image/png", "image:selected"],
        ["walk.mp4", "video/mp4", "https://example.test/walk.mp4"],
        ["sample.wav", "audio/*", "audio:sample"],
        ["notes.pdf", "application/octet-stream", "file:notes"],
    ]);
    assert.deepEqual(attachmentImageReferences(attachments), [{ storageKey: "image:selected" }]);
    assert.deepEqual(attachments.filter(isFileAttachment).map(item => item.name), ["notes.pdf"]);

    const [updated] = upstreamAttachments([{ ...photo, metadata: { ...photo.metadata, primaryImageId: "old" } }]);
    assert.equal(updated.id, attachments[0].id);
    assert.notEqual(attachmentDraftKey(updated), attachmentDraftKey(attachments[0]));
    const history = JSON.parse(JSON.stringify(sent("history", attachments))) as SketchupTurn;
    assert.deepEqual(savedAttachments(history), attachments);
    assert.deepEqual(attachmentImageReferences(savedAttachments(history)), [{ storageKey: "image:selected" }]);
});

test("SketchUp Agent 通过上游节点读取原始 DXF、SKP 和 GLB 文件引用", () => {
    const cad = node("drawing", "cadcraft:drawing", "CAD 图纸", {
        mediaKind: "image", storageKey: "image:cad-preview", cadSlot: "drawing", cadName: "plan.dxf",
        attachments: [{ slot: "drawing", storageKey: "file:dxf" }],
    });
    const empty = { ...cad, metadata: { ...cad.metadata, attachments: [] } };
    assert.equal(missingCadOriginal([empty], upstreamAttachments([empty])), true);
    assert.equal(missingCadOriginal([cad], upstreamAttachments([cad])), false);
    assert.equal(sketchupDelegateCommand.command.id, "sketchup-viewer:delegate");
    const models = ["skp", "glb"].map(extension => node(extension, "sketchup-viewer:model", "SketchUp 模型", {
        mediaKind: "image", storageKey: "image:model-preview", sketchupView: { slot: "model", name: `seat.${extension}` },
        attachments: [{ slot: "model", storageKey: `file:${extension}` }],
    }));
    const attachments = upstreamAttachments([cad, ...models]);
    assert.deepEqual(attachments.map(({ name, storageKey }) => [name, storageKey]), [
        ["plan.dxf", "file:dxf"], ["seat.skp", "file:skp"], ["seat.glb", "file:glb"],
    ]);
    assert.deepEqual(attachmentImageReferences(attachments), []);
    const [preview] = upstreamAttachments([{ ...models[1], metadata: { ...models[1].metadata, attachments: [] } }]);
    assert.equal(preview.mimeType, "image/*");
    assert.equal(preview.storageKey, "image:model-preview");
});

test("SketchUp Agent 上游图片通过宿主预览、存储或 URL 恢复缩略图", async () => {
    const url = "https://example.test/seat.png";
    const [stored, remote] = upstreamAttachments([
        node("stored", "image", "本地图片", { storageKey: "image:seat" }),
        node("remote", "image", "远程图片", { content: url }),
    ]);
    const [historyStored, historyRemote] = savedAttachments(sent("history", [stored, remote]));
    assert.deepEqual(attachmentImageReferences([historyStored, historyRemote]), [{ storageKey: "image:seat" }, { url }]);
    const signal = new AbortController().signal;
    const preview = new Blob(["preview"], { type: "image/png" });
    const original = new Blob(["original"], { type: "image/png" });
    const readFile = async () => assert.fail("上游图片不使用插件私有存储");
    let reads = 0;
    assert.equal(await readAttachmentImage(historyStored, {
        async preview(key) { assert.equal(key, "image:seat"); return preview; },
        async read() { assert.fail("命中缓存时无需读取原图"); },
    }, readFile, signal), preview);
    const images = {
        async preview(key: string) { assert.equal(key, "image:seat"); return null; },
        async read(key: string | undefined, sourceUrl: string | undefined) {
            assert.deepEqual([key, sourceUrl], reads++ === 0 ? ["image:seat", undefined] : [undefined, url]);
            return original;
        },
    };
    assert.equal(await readAttachmentImage(historyStored, images, readFile, signal), original);
    assert.equal(await readAttachmentImage(historyRemote, images, readFile, signal), original);
    assert.equal(await readAttachmentImage(historyRemote, {
        ...images, async read() { throw new Error("图片加载失败"); },
    }, readFile, signal), null);
});
