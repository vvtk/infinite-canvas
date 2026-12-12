import assert from "node:assert/strict";
import { test } from "node:test";
import { createVideoEncoderAssets } from "@infinite-canvas/video-runtime/encoder-assets";

const sources = { classWorkerURL: "https://canvas.example/__plugin_modules__/worker.js", coreURL: "https://canvas.example/__plugin_modules__/core.js", wasmURL: "https://canvas.example/__plugin_modules__/core.wasm" };

test("应用 worker 保留原模块 URL，仅将 Core 与 WASM 转成 Blob", async t => {
    const fetched: string[] = [];
    const revoked: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string) => { fetched.push(url); return new Response("asset"); });
    t.mock.method(URL, "createObjectURL", () => `blob:asset-${fetched.length}`);
    t.mock.method(URL, "revokeObjectURL", (url: string) => revoked.push(url));
    const assets = await createVideoEncoderAssets({ ...sources, fetchWorker: false }, new AbortController().signal);
    assert.equal(assets.config.classWorkerURL, sources.classWorkerURL);
    assert.deepEqual(fetched, [sources.coreURL, sources.wasmURL]);
    assets.dispose();
    assert.deepEqual(revoked, [assets.config.coreURL, assets.config.wasmURL]);
});

test("页面顺序读取编码资源并提供正确 MIME 的 Blob URL，释放可重复调用", async t => {
    const controller = new AbortController();
    const fetched: string[] = [];
    const blobs: Blob[] = [];
    const revoked: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        assert.equal(init.signal, controller.signal);
        fetched.push(url);
        return new Response("resource", { headers: { "Content-Type": "application/octet-stream" } });
    });
    t.mock.method(URL, "createObjectURL", (blob: Blob) => { blobs.push(blob); return `blob:https://canvas.example/${blobs.length}`; });
    t.mock.method(URL, "revokeObjectURL", (url: string) => revoked.push(url));
    const assets = await createVideoEncoderAssets(sources, controller.signal);
    assert.deepEqual(fetched, Object.values(sources));
    assert.deepEqual(blobs.map(blob => blob.type), ["text/javascript", "text/javascript", "application/wasm"]);
    for (const value of Object.values(assets.config)) {
        // FFmpeg.load uses this exact URL resolution before new Worker(..., { type: 'module' }).
        assert.equal(new URL(value, "https://canvas.example/chunk.js").href, value);
    }
    assert.deepEqual(revoked, []);
    assets.dispose();
    assets.dispose();
    assert.deepEqual(revoked, Object.values(assets.config));
});

test("资源 HTTP 失败立即停止并撤销此前成功创建的 URL", async t => {
    const fetched: string[] = [];
    const revoked: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string) => {
        fetched.push(url);
        return new Response("resource", { status: fetched.length === 2 ? 404 : 200 });
    });
    t.mock.method(URL, "createObjectURL", () => "blob:first");
    t.mock.method(URL, "revokeObjectURL", (url: string) => revoked.push(url));
    await assert.rejects(createVideoEncoderAssets(sources, new AbortController().signal), /coreURL.*HTTP 404/);
    assert.deepEqual(fetched, [sources.classWorkerURL, sources.coreURL]);
    assert.deepEqual(revoked, ["blob:first"]);
});

test("取消资源读取会保留原因、撤销已创建 URL 且不再读取后续资源", async t => {
    const controller = new AbortController();
    const reason = new Error("QA cancel");
    const revoked: string[] = [];
    let calls = 0;
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
        assert.equal(init.signal, controller.signal);
        calls++;
        if (calls === 2) controller.abort(reason);
        return new Response("resource");
    });
    t.mock.method(URL, "createObjectURL", () => "blob:first");
    t.mock.method(URL, "revokeObjectURL", (url: string) => revoked.push(url));
    await assert.rejects(createVideoEncoderAssets(sources, controller.signal), error => error === reason);
    assert.equal(calls, 2);
    assert.deepEqual(revoked, ["blob:first"]);
});
