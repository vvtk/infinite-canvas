import assert from "node:assert/strict";
import { test } from "node:test";
import { builtinCallScripts } from "../src/call-scripts/builtin.ts";
import { toModelError } from "../src/execute.ts";
import { localModelRequestSchema, ModelExecutionError } from "@infinite-canvas/shared/model-http";

const image = "data:image/png;base64,AA==";
const video = "data:video/webm;base64,AQ==";
const output = "data:image/png;base64,Ag==";
const defaults = { model: "video-image-model", prompt: "提取视频里的猫，显示三视图", images: [image], videos: [video], baseUrl: "https://provider.example/v1", apiKey: "test", options: { count: 1 } };
const run = (id: string, params: object, utils: object) => {
    const script = builtinCallScripts.find(script => script.id === id)!;
    return new Function(script.source + "\nreturn main;")()({ ...defaults, ...params, utils });
};

for (const images of [[], [image]]) {
    test(`Gemini 生图保留视频原件与 MIME，图片数量 ${images.length}`, async () => {
        const sources: string[] = [];
        assert.deepEqual(await run("gemini-image", { images }, {
            toDataUrl: async (source: string) => { sources.push(source); return source === "blob:video" ? video : source; },
            request: async ({ data }: any) => {
                assert.deepEqual(data.contents[0].parts, [
                    { text: defaults.prompt },
                    ...images.map(() => ({ inlineData: { mimeType: "image/png", data: "AA==" } })),
                    { inlineData: { mimeType: "video/webm", data: "AQ==" } },
                ]);
                return { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "Ag==" } }] } }] };
            },
        }), [output]);
        assert.deepEqual(sources, [...images, video]);
    });
}

for (const source of [video, "blob:video", "https://cdn.example/video.webm"]) {
    test(`Chat 生图按 video_url 传递视频：${source.split(":")[0]}`, async () => {
        assert.deepEqual(await run("openai-chat-image", { videos: [source] }, {
            http: { url: (path: string) => path },
            toDataUrl: async (url: string) => { assert.equal(url, "blob:video"); return video; },
            request: async ({ data }: any) => {
                assert.deepEqual(data.messages[0].content, [
                    { type: "text", text: defaults.prompt },
                    { type: "image_url", image_url: { url: image } },
                    { type: "video_url", video_url: { url: source.startsWith("blob:") ? video : source } },
                ]);
                return { choices: [{ message: { images: [{ type: "image_url", image_url: { url: output } }] } }] };
            },
        }), [output]);
    });
}

for (const id of ["openai-image", "openai-responses-image", "agnes-image", "grok-image"]) {
    test(`${id} 拒绝视频参考，不提交缺少素材的纯文生图请求`, async () => {
        await assert.rejects(run(id, {}, {
            request: () => assert.fail("不支持视频时不能发送请求"),
            http: { post: () => assert.fail("不支持视频时不能发送请求") },
        }), (error: Error) => {
            const mapped = toModelError(error);
            assert.ok(mapped instanceof ModelExecutionError);
            assert.equal(mapped.code, "SCRIPT_IMAGE_VIDEO_UNSUPPORTED");
            assert.match(mapped.message, /不支持视频输入/);
            return true;
        });
    });
}

test("生图模型拒绝视频时保留上游原因", async () => {
    for (const id of ["gemini-image", "openai-chat-image"]) {
        await assert.rejects(run(id, {}, {
            http: { url: (path: string) => path },
            toDataUrl: async (source: string) => source,
            request: async () => ({ error: { message: "当前模型不接受 video/webm" } }),
        }), (error: Error) => {
            assert.equal(toModelError(error).message, "当前模型不接受 video/webm");
            return true;
        });
    }
});

test("本地生图协议保留视频存储引用与外链，拒绝非法引用", () => {
    const call = { groupId: "group", scriptId: "gemini-image", script: "", systemPrompt: "", model: defaults.model, reasoningEffort: "auto" };
    for (const source of [{ collection: "media", key: "video-key" }, { url: "https://cdn.example/video.webm" }]) {
        const request = localModelRequestSchema.parse({ action: "image", call, prompt: defaults.prompt, images: [], videos: [source] });
        assert.deepEqual(request.videos, [source]);
    }
    assert.equal(localModelRequestSchema.safeParse({ action: "image", call, videos: [{}] }).success, false);
});
