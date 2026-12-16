import assert from "node:assert/strict";
import { test } from "node:test";
import { openaiScripts } from "../src/call-scripts/openai.ts";
import { geminiScripts } from "../src/call-scripts/gemini.ts";
import { anthropicScripts } from "../src/call-scripts/anthropic.ts";
import { localModelRequestSchema } from "@infinite-canvas/shared/model-http";

const video = "data:video/webm;base64,AQ==";
const image = "data:image/png;base64,AA==";
const blob = new Blob(["video"], { type: "video/webm" });
const defaults = { model: "video-reader", baseUrl: "https://provider.example/v1", apiKey: "test", reasoningEffort: "auto" };
const scripts = [...openaiScripts, ...geminiScripts, ...anthropicScripts];
const run = (id: string, messages: unknown[], utils: unknown) => {
    const script = scripts.find(script => script.id === id)!;
    return new Function(script.source + "\nreturn main;")()({ ...defaults, messages, utils });
};
const messages = (url: string) => [{ role: "user", content: [
    { type: "text", text: "描述视频" },
    { type: "image_url", image_url: { url: image } },
    { type: "video_url", video_url: { url }, mimeType: "video/webm" },
] }];

for (const source of [video, "blob:video", "https://cdn.example/video.webm"]) {
    test(`Chat Completions 保留混合图文与视频原件：${source.split(":")[0]}`, async () => {
        let calls = 0;
        const result = await run("openai-chat-text", messages(source), {
            http: { url: (path: string) => "https://provider.example/v1" + path },
            toDataUrl: async (url: string) => { assert.equal(url, "blob:video"); return video; },
            onDelta() {},
            stream: async (request: any, onEvent: (event: unknown) => void) => {
                calls++;
                assert.deepEqual(request.data.messages[0].content, [
                    { type: "text", text: "描述视频" },
                    { type: "image_url", image_url: { url: image } },
                    { type: "video_url", video_url: { url: source.startsWith("blob:") ? video : source } },
                ]);
                onEvent({ choices: [{ delta: { content: "收到视频" }, finish_reason: "stop" }] });
            },
        });
        assert.equal(result, "收到视频");
        assert.equal(calls, 1);
    });

    test(`Gemini 保留视频 MIME 和原件：${source.split(":")[0]}`, async () => {
        let calls = 0;
        const result = await run("gemini-text", messages(source), {
            toDataUrl: async (url: string) => { assert.equal(url, "blob:video"); return video; },
            onDelta() {},
            stream: async (request: any, onEvent: (event: unknown) => void) => {
                calls++;
                assert.deepEqual(request.data.contents[0].parts, [
                    { text: "描述视频" },
                    { inlineData: { mimeType: "image/png", data: "AA==" } },
                    source.startsWith("https:")
                        ? { fileData: { fileUri: source, mimeType: "video/webm" } }
                        : { inlineData: { mimeType: "video/webm", data: "AQ==" } },
                ]);
                onEvent({ candidates: [{ content: { parts: [{ text: "收到视频" }] } }] });
            },
        });
        assert.equal(result, "收到视频");
        assert.equal(calls, 1);
    });
}

for (const failure of [false, true]) {
    test(`Responses 上传原件并清理本次文件：${failure ? "生成失败" : "生成成功"}`, async () => {
        const calls: string[] = [];
        const result = run("openai-text", messages("asset:video"), {
            http: { url: (path: string) => "https://provider.example/v1" + path },
            toBlob: async (url: string) => { assert.equal(url, "asset:video"); return blob; },
            onDelta() {},
            request: async (request: any) => {
                calls.push(request.method + " " + request.url);
                if (request.method === "delete") return {};
                assert.equal(request.data.get("purpose"), "user_data");
                assert.equal(request.data.get("file").type, "video/webm");
                assert.equal(await request.data.get("file").text(), "video");
                return { id: "file-video" };
            },
            stream: async (request: any, onEvent: (event: unknown) => void) => {
                calls.push("stream");
                assert.deepEqual(request.data.input[0].content, [
                    { type: "input_text", text: "描述视频" },
                    { type: "input_image", image_url: image },
                    { type: "input_video_reference", execution: "server", file_id: "file-video" },
                ]);
                assert.deepEqual(request.data.tools, [{ type: "video_read", execution: "server" }]);
                if (failure) throw new Error("模型拒绝视频");
                onEvent({ type: "response.output_text.delta", delta: "收到视频" });
            },
        });
        if (failure) await assert.rejects(result, /模型拒绝视频/);
        else assert.equal(await result, "收到视频");
        assert.deepEqual(calls, ["post https://provider.example/v1/files", "stream", "delete https://provider.example/v1/files/file-video"]);
    });
}

test("Responses 视频上传失败时不提交缺少视频的文本请求，并清理之前上传的文件", async () => {
    const calls: string[] = [];
    const content = messages("asset:video");
    content[0].content.push({ type: "video_url", video_url: { url: "asset:second" }, mimeType: "video/webm" });
    let uploads = 0;
    await assert.rejects(run("openai-text", content, {
        http: { url: (path: string) => path },
        toBlob: async () => blob,
        request: async ({ method }: any) => {
            calls.push(method);
            if (method === "delete") return {};
            if (uploads++) throw new Error("视频上传失败");
            return { id: "file-first" };
        },
        stream: async () => assert.fail("上传失败后不能发送文本请求"),
    }), /视频上传失败/);
    assert.deepEqual(calls, ["post", "post", "delete"]);
});

test("Messages 协议明确拒绝视频，不发送缺少素材的请求", async () => {
    await assert.rejects(run("anthropic-text", messages(video), {
        toDataUrl: async (url: string) => url,
        stream: async () => assert.fail("不支持的视频不能静默丢弃"),
    }), /SCRIPT_TEXT_VIDEO_UNSUPPORTED/);
});

test("本地模型协议保留视频存储引用、链接和 MIME，拒绝非法引用", () => {
    const call = { groupId: "group", scriptId: "gemini-text", script: "", systemPrompt: "", model: "video-reader", reasoningEffort: "auto" };
    for (const source of [{ collection: "media", key: "video-key" }, { url: "https://cdn.example/video.webm" }]) {
        const message = { role: "user", content: [{ type: "video_url", video_url: source, mimeType: "video/webm" }] };
        const request = localModelRequestSchema.parse({ action: "text", call, messages: [message] });
        assert.deepEqual(request.messages, [message]);
    }
    assert.equal(localModelRequestSchema.safeParse({ action: "text", call, messages: [{ role: "user", content: [{ type: "video_url", video_url: {} }] }] }).success, false);
});
