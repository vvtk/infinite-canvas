import assert from "node:assert/strict";
import { test } from "node:test";
import { formatConfigReference } from "@infinite-canvas/shared/canvas/config-references";
import { formatAttachmentContext, savedAttachments, upstreamAttachments } from "../src/agent-attachments";
import { buildAgentPromptSources, getAgentReferenceNodes, resolveAgentPrompt } from "../src/agent-prompt-references";
import type { ReadonlyCanvasNode } from "../src/types";

function modelNode(id: string, type: "cadcraft:drawing" | "sketchup-viewer:model", title: string, name: string): ReadonlyCanvasNode {
    return {
        id, type, title, width: 400, height: 282, position: { x: 0, y: 0 },
        metadata: {
            ...(type === "cadcraft:drawing" ? { cadSlot: "original", cadName: name } : { sketchupView: { slot: "original", name } }),
            mediaKind: "image", storageKey: `preview:${id}`, attachments: [{ slot: "original", storageKey: `file:${id}:${name}` }],
        },
    };
}

const targetId = "agent-node";

test("CAD 与 SketchUp 的 @ 引用优先显示保存文件名，预览图保留节点标题", () => {
    const cad = modelNode("cad", "cadcraft:drawing", "CAD", "首层.DXF");
    const sketchup = modelNode("skp", "sketchup-viewer:model", "SketchUp", "原建筑.skp");
    const glb = modelNode("glb", "sketchup-viewer:model", "SketchUp", "合并家具.glb");
    const preview = { ...glb, id: "preview", metadata: { ...glb.metadata, attachments: [] } };
    const nodes = [cad, sketchup, glb, preview];
    const sources = buildAgentPromptSources(nodes, nodes, targetId);
    assert.deepEqual([...sources.values()].map(({ title, kind, subtitle }) => [title, kind, subtitle]), [
        ["首层.DXF", "file", ""], ["原建筑.skp", "file", ""], ["合并家具.glb", "file", ""], ["SketchUp", "image", undefined],
    ]);
    const resolved = resolveAgentPrompt(`读取 ${sources.get(glb.id)!.token}`, sources, [], [], () => undefined);
    assert.equal(resolved.text, "读取 @合并家具.glb");
    assert.deepEqual(resolved.attachments.map(({ nodeId, storageKey }) => [nodeId, storageKey]), [[glb.id, "file:glb:合并家具.glb"]]);
});

test("同名模型的候选提供节点标题或 ID，发送时能用节点 ID 找到本轮附件", () => {
    const nodes = [
        modelNode("west-a", "sketchup-viewer:model", "西侧", "建筑.glb"),
        modelNode("west-b", "sketchup-viewer:model", "西侧", "建筑.glb"),
        modelNode("east", "sketchup-viewer:model", "东侧", "建筑.glb"),
        modelNode("cad-a", "cadcraft:drawing", "CAD", "平面.dxf"),
        modelNode("cad-b", "cadcraft:drawing", "CAD", "平面.dxf"),
    ];
    const sources = buildAgentPromptSources(nodes, nodes, targetId);
    assert.deepEqual([...sources.values()].map(source => source.subtitle), ["西侧 · west-a", "西侧 · west-b", "东侧", "CAD · cad-a", "CAD · cad-b"]);
    assert.equal(sources.get("west-b")!.token, formatConfigReference("west-b"));
    const resolved = resolveAgentPrompt(sources.get("west-b")!.token, sources, upstreamAttachments(nodes), [], () => undefined);
    assert.equal(resolved.text, "@建筑.glb（节点 ID：west-b）");
    const sent = resolved.attachments.map((attachment, index) => ({ ...attachment, id: `turn:${index + 1}` }));
    const prefix = "\n本轮附件：";
    const metadata = JSON.parse(formatAttachmentContext("本轮附件", sent).slice(prefix.length));
    assert.deepEqual(metadata.find((item: { nodeId: string }) => item.nodeId === "west-b"), {
        attachmentId: "turn:2", name: "建筑.glb", mimeType: "model/gltf-binary", source: "upstream", nodeId: "west-b",
    });
    assert.equal(sent.find(attachment => attachment.id === "turn:2")?.storageKey, "file:west-b:建筑.glb");
});

test("替换节点文件更新草稿引用，历史仍保存发送时的文件，断线后拒绝引用", () => {
    const before = modelNode("cad", "cadcraft:drawing", "CAD", "旧图.dxf");
    const after = modelNode("cad", "cadcraft:drawing", "CAD", "新图.dxf");
    const token = formatConfigReference(before.id);
    const resolve = (upstream: ReadonlyCanvasNode[], nodes = upstream) => resolveAgentPrompt(
        token, buildAgentPromptSources(upstream, nodes, targetId), [], [], id => nodes.find(node => node.id === id)?.title,
    );
    const sent = resolve([before]);
    const record = { attachments: sent.attachments };
    assert.equal(sent.text, "@旧图.dxf");
    assert.equal(resolve([after]).text, "@新图.dxf");
    assert.deepEqual(savedAttachments(record).map(({ name, storageKey }) => [name, storageKey]), [["旧图.dxf", "file:cad:旧图.dxf"]]);
    assert.throws(() => resolve([], [after]), /引用「CAD」已断开/);
});

test("组引用自动展开文本、图片与原件，排除自身和组外节点，直连与 @ 不重复发送", () => {
    const node = (id: string, type: string, metadata: ReadonlyCanvasNode["metadata"] = {}) => ({
        id, type, title: id, width: 400, height: 282, position: { x: 0, y: 0 }, metadata,
    });
    const group = node("group", "group");
    const notes = node("notes", "text", { groupId: group.id, content: "墙高 3 米" });
    const image = node("image", "image", { groupId: group.id, storageKey: "photo" });
    const cad = modelNode("cad", "cadcraft:drawing", "CAD", "平面.dxf");
    const drawing = { ...cad, metadata: { ...cad.metadata, groupId: group.id } };
    const self = node(targetId, "sketchup-viewer:model", { groupId: group.id, storageKey: "self-preview", mediaKind: "image" });
    const nodes = [group, notes, image, drawing, self, node("outside", "text", { content: "不得引用" })];
    const upstream = [group, notes, image];
    const materials = getAgentReferenceNodes(upstream, nodes, targetId);
    assert.deepEqual(materials.map(node => node.id), [notes.id, image.id, drawing.id]);
    const sources = buildAgentPromptSources(upstream, nodes, targetId);
    assert.deepEqual([...sources.keys()], [group.id, notes.id, image.id, drawing.id]);
    assert.equal(sources.get(group.id)!.subtitle, "image、平面.dxf、notes");
    const selected = resolveAgentPrompt(sources.get(drawing.id)!.token, sources, [], [], () => undefined);
    assert.deepEqual(selected.attachments.map(file => file.storageKey), ["file:cad:平面.dxf"]);
    const attachments = upstreamAttachments(materials);
    const texts = sources.get(group.id)!.texts;
    const plain = resolveAgentPrompt("按资料建模", sources, attachments, texts, () => undefined);
    assert.deepEqual(plain.textReferences, [{ id: notes.id, title: notes.title, text: "墙高 3 米" }]);
    assert.deepEqual(plain.attachments.map(file => file.storageKey), ["photo", "file:cad:平面.dxf"]);
    const mentioned = resolveAgentPrompt(sources.get(group.id)!.token, sources, attachments, texts, () => undefined);
    assert.deepEqual(mentioned.attachments, plain.attachments);
    assert.deepEqual(mentioned.textReferences, plain.textReferences);
    assert.deepEqual(getAgentReferenceNodes([], nodes, targetId), []);
    assert.deepEqual(getAgentReferenceNodes([group], nodes.filter(node => node.id !== image.id), targetId).map(node => node.id), [notes.id, drawing.id]);
    const after = buildAgentPromptSources([group], nodes.filter(node => node.id !== image.id), targetId);
    assert.deepEqual([...after.keys()], [group.id, notes.id, drawing.id]);
    assert.throws(() => resolveAgentPrompt(sources.get(image.id)!.token, after, [], [], () => image.title), /已断开或素材已移除/);
});

test("@ 合并上游与附件栏，重复素材只发送一次，同名附件按身份解析", () => {
    const cad = modelNode("source", "cadcraft:drawing", "底图", "首层.dxf");
    const [original] = upstreamAttachments([cad]);
    const duplicate = { ...original, source: "upload" as const, id: "copy" };
    const image = { id: "a]1", name: "照片.png", mimeType: "image/png", source: "upload" as const, storageKey: "a", modelStorageKey: "preview-a" };
    const other = { ...image, id: "b", storageKey: "b", modelStorageKey: "preview-b" };
    const files = [original, duplicate, image, other];
    const sources = buildAgentPromptSources([cad], [cad], targetId, [], undefined, files);
    assert.equal(sources.size, 3);
    assert.match(sources.get(cad.id)!.keywords!, /底图/);
    const selected = [...sources.values()].find(source => source.image === image)!;
    const draft = resolveAgentPrompt(`${selected.token} 和 ${selected.token}`, sources, files, [], () => undefined);
    assert.equal(draft.text, "@照片.png（本轮附件2） 和 @照片.png（本轮附件2）");
    assert.deepEqual(draft.attachments, [original, image, other]);
    const removed = buildAgentPromptSources([], [], targetId, [], undefined, [other]);
    assert.throws(() => resolveAgentPrompt(selected.token, removed, [other], [], () => undefined), /附件已移除/);
});

test("@ 可选择当前模型和复合节点单项原件，整节点与原件共同引用不重复", () => {
    const model = { id: "current", source: "current" as const, name: "当前.skp", storageKey: "current-file", mimeType: "application/octet-stream" };
    const node = { ...modelNode("multi", "cadcraft:drawing", "复合节点", "图纸.dxf"), type: "file",
        metadata: { attachments: [{ slot: "立面.dxf", storageKey: "first" }, { slot: "建筑.glb", storageKey: "second" }] } };
    const files = [model, ...upstreamAttachments([node])];
    const sources = buildAgentPromptSources([node], [node], targetId, [], undefined, files);
    const pick = (name: string) => [...sources.values()].find(source => source.title === name)!.token;
    const draft = resolveAgentPrompt(`${pick("当前.skp")} ${pick("建筑.glb")} ${pick("复合节点")}`, sources, [], [], () => undefined);
    assert.deepEqual(draft.attachments.map(a => a.storageKey), ["current-file", "second", "first"]);
});

test("历史回合重新编号后恢复上传引用，文本引用读取当前主结果", () => {
    const file = { id: "upload-x", mentionId: "draft-x", source: "upload" as const, name: "照片.png", modelStorageKey: "image-x", mimeType: "image/png" };
    const note: ReadonlyCanvasNode = { id: "note", title: "说明", type: "text", width: 400, height: 282, position: { x: 0, y: 0 },
        metadata: { content: "旧正文", primaryTextId: "second", texts: [{ id: "second", status: "success", content: "新正文" }] } };
    const sources = buildAgentPromptSources([note], [note], targetId, [], undefined, [file]);
    const prompt = [...sources.values()].map(s => s.token).join(" ");
    const draft = resolveAgentPrompt(prompt, sources, [file], [], () => undefined);
    assert.equal(draft.mentionDraft, prompt);
    const saved = savedAttachments({ attachments: [{ ...file, id: "turn:1" }] });
    const restored = buildAgentPromptSources([note], [note], targetId, [], undefined, saved);
    const retry = resolveAgentPrompt(draft.mentionDraft!, restored, saved, [], () => undefined);
    assert.equal(retry.text, draft.text);
    assert.deepEqual(retry.attachments, saved);
    assert.equal(retry.textReferences[0].text, "新正文");
});

test("同名文档使用附件 ID 区分，引用历史文档不重复附加原件", () => {
    const previous = { id: "previous", storageKey: "file:previous", name: "方案.pdf", mimeType: "application/pdf" };
    const file = { ...previous, id: "new", storageKey: "file:new", source: "upload" as const };
    const sources = buildAgentPromptSources([], [], targetId, [], undefined, [file], [previous, file]);
    const prompt = [...sources.values()].map(source => source.token).join(" 和 ");
    const result = resolveAgentPrompt(prompt, sources, [file], [], () => undefined);
    assert.equal(result.text, "@方案.pdf（附件 ID：new） 和 @方案.pdf（附件 ID：previous）");
    assert.deepEqual(result.attachments, [file]);
    assert.throws(() => resolveAgentPrompt(prompt, buildAgentPromptSources([], [], targetId, [], undefined, [file]), [file], [], () => undefined));
});
