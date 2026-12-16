import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryStorage, createMemoryWorkspaceConfig } from "./helpers/storage";
import { initializeStorage, storage } from "../src/services/storage/runtime";
import { initializeWorkspaceConfig } from "../src/services/workspace-config/runtime";
import { initializeNetwork } from "../src/services/network/runtime";
import type { ImageModelRequest } from "@infinite-canvas/shared/model-execution";

initializeStorage(createMemoryStorage());
initializeWorkspaceConfig(createMemoryWorkspaceConfig());
initializeNetwork({ kind: "browser", url: url => url });
const { createBrowserModels } = await import("../src/services/api/models/browser");
const { createHttpModels } = await import("../src/services/api/models/http");
const { useCallScriptStore, callScriptsReady } = await import("../src/stores/use-call-script-store");
await callScriptsReady;
const script = {
    id: "image-video-fixture", name: "视频参考生图测试", description: "", capability: "image" as const,
    source: `async function main({images, videos, utils}) {
        if (images.length !== 1 || videos.length !== 1) throw new Error('素材数量不符');
        const blob = await utils.toBlob(videos[0]);
        if (blob.type !== 'video/webm' || await blob.text() !== 'video') throw new Error('视频原件丢失');
        return ['data:image/png;base64,AA=='];
    }`,
};
useCallScriptStore.setState({ scripts: [script] });
const request: ImageModelRequest = {
    call: { groupId: "fixture", model: "fixture", baseUrl: "https://provider.invalid/v1", apiKey: "fixture", systemPrompt: "", reasoningEffort: "auto", scriptId: script.id, script: script.source },
    prompt: "提取视频里的猫，显示三视图",
    images: [{ url: "https://cdn.invalid/reference.png" }], videos: [{ storageKey: "video-key" }], options: { count: 1 },
};
await storage.media.setItem("video-key", new Blob(["video"], { type: "video/webm" }));

test("Web 生图读取视频原件，成功与失败后均释放临时 URL", async () => {
    const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
    const created: string[] = [], revoked: string[] = [];
    URL.createObjectURL = blob => { const url = create(blob); created.push(url); return url; };
    URL.revokeObjectURL = url => { revoked.push(url); revoke(url); };
    try {
        const adapter = createBrowserModels();
        assert.deepEqual(await adapter.generateImages(request), ["data:image/png;base64,AA=="]);
        await assert.rejects(adapter.generateImages({ ...request, images: [] }));
        assert.equal(created.length, 2);
        assert.deepEqual(revoked, created);
    } finally {
        URL.createObjectURL = create;
        URL.revokeObjectURL = revoke;
    }
});

test("本地生图请求保留视频存储身份与外链，不降级为纯文生图", async () => {
    const fetch = globalThis.fetch;
    const bodies: any[] = [];
    globalThis.fetch = async (url, init) => {
        assert.equal(url, "/api/models/execute");
        bodies.push(JSON.parse(init!.body as string));
        return new Response('data: {"type":"result","result":[]}\n\n', { headers: { "content-type": "text/event-stream" } });
    };
    try {
        const adapter = createHttpModels();
        await adapter.generateImages(request);
        await adapter.generateImages({ ...request, videos: [{ url: "https://cdn.invalid/reference.webm" }] });
        assert.deepEqual(bodies.map(body => body.videos), [[{ collection: "media", key: "video-key" }], [{ url: "https://cdn.invalid/reference.webm" }]]);
        assert.ok(bodies.every(body => body.action === "image" && body.images.length === 1 && body.prompt === request.prompt));
    } finally { globalThis.fetch = fetch; }
});

test("生图结果快照序列化后仍可恢复原视频用于重试", async () => {
    const { defaultConfig } = await import("../src/stores/use-config-store");
    const { buildImageGenerationMetadata } = await import("../src/lib/canvas/canvas-node-factory");
    const { resolveMetadataReferences } = await import("../src/lib/canvas/canvas-generation-helpers");
    const { imageGenerationSnapshotSchema } = await import("@infinite-canvas/shared/canvas/schema/canvas");
    const metadata = buildImageGenerationMetadata("generation", defaultConfig, 1, [], [{ id: "video", name: "猫.webm", type: "video/webm", storageKey: "video-key" }]);
    const snapshot = imageGenerationSnapshotSchema.parse(JSON.parse(JSON.stringify({
        generationType: metadata.generationType, prompt: request.prompt, model: defaultConfig.model,
        size: defaultConfig.size, quality: defaultConfig.quality, background: defaultConfig.background, references: metadata.references,
    })));
    const restored = resolveMetadataReferences(snapshot.references);
    assert.deepEqual(restored.images, []);
    assert.deepEqual(restored.videos.map(video => video.storageKey), ["video-key"]);
});
