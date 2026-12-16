import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { geminiOmniVideoScript } from "../src/call-scripts/gemini-omni.ts";
import { readVideoScriptSettings } from "../src/video-settings.ts";

const example = await readFile(new URL("../../../apps/docs/public/examples/gemini-omni-video.js", import.meta.url), "utf8");
const defaults = {
    model: "models/gemini-omni-1.2-flash", baseUrl: "https://provider.example/v1beta", apiKey: "test-key",
    prompt: "保持人物与场景一致", images: ["first", "second"], videos: [], audios: [],
    options: { seconds: "30", mode: "frames", ratio: "16:9", resolution: "720p" },
};

for (const [name, source] of [["内置脚本", geminiOmniVideoScript.source], ["独立示例", example]]) {
    const run = new Function(`${source}\nreturn main;`)();
    test(`Gemini Omni ${name} 最多 15 秒，所有图片按全能参考提交`, async () => {
        assert.deepEqual(readVideoScriptSettings(source), { maxSeconds: 15, maxImages: 6, modes: ["reference"] });
        for (const [seconds, expected] of [["30", "15s"], ["15", "15s"], ["12", "12s"], [undefined, "6s"]]) {
            const calls: unknown[] = [];
            const result = await run({ ...defaults, options: { ...defaults.options, seconds }, utils: {
                toDataUrl: async (image: string) => `data:image/png;base64,${image === "first" ? "AA==" : "AQ=="}`,
                request: async (request: unknown) => { calls.push(request); return { id: "task-1" }; },
            } });
            assert.deepEqual(result, { id: "task-1" });
            assert.deepEqual(calls, [{
                method: "post", url: "https://provider.example/v1beta/interactions",
                headers: { "x-goog-api-key": "test-key", "Content-Type": "application/json" },
                data: {
                    model: "gemini-omni-1.2-flash",
                    input: [
                        { type: "image", mime_type: "image/png", data: "AA==" },
                        { type: "image", mime_type: "image/png", data: "AQ==" },
                        { type: "text", text: defaults.prompt },
                    ],
                    background: true, store: true,
                    response_format: { type: "video", aspect_ratio: "16:9", duration: expected, resolution: "720p" },
                },
            }]);
        }
    });

    test(`Gemini Omni ${name} 保留任务查询、完成下载和上游错误`, async () => {
        const video = new Blob(["video"], { type: "video/mp4" });
        for (const [state, expected] of [
            [{ status: "in_progress" }, { status: "pending" }],
            [{ status: "failed", error: { message: "上游失败原因" } }, { status: "failed", message: "上游失败原因" }],
            [{ status: "completed", steps: [{ type: "model_output", content: [{ type: "video", mime_type: "video/mp4", data: "AA==" }] }] }, { status: "completed", result: video }],
        ]) {
            const result = await run({ ...defaults, options: {}, taskId: "task/1", utils: {
                request: async (request: { method: string; url: string }) => {
                    assert.equal(request.method, "get");
                    assert.equal(request.url, "https://provider.example/v1beta/interactions/task%2F1");
                    return state;
                },
                toBlob: async (url: string) => { assert.equal(url, "data:video/mp4;base64,AA=="); return video; },
            } });
            assert.deepEqual(result, expected);
        }
    });

    test(`Gemini Omni ${name} 继续拒绝未支持的音视频参考`, async () => {
        for (const media of [{ videos: ["video"] }, { audios: ["audio"] }]) {
            await assert.rejects(run({ ...defaults, ...media, utils: {} }), /请移除视频和音频参考/);
        }
    });

    test(`Gemini Omni ${name} 接受六张图片，七张在读取和请求之前拒绝`, async () => {
        let reads = 0;
        let requests = 0;
        const utils = {
            toDataUrl: async () => { reads++; return "data:image/png;base64,AA=="; },
            request: async (request: { data: { input: { type: string }[] } }) => {
                requests++;
                assert.equal(request.data.input.filter(part => part.type === "image").length, 6);
                return { id: "six-images" };
            },
        };
        assert.deepEqual(await run({ ...defaults, images: Array(6).fill("image"), utils }), { id: "six-images" });
        assert.equal(reads, 6);
        assert.equal(requests, 1);
        await assert.rejects(run({ ...defaults, images: Array(7).fill("image"), utils }), /最多支持 6 张参考图/);
        assert.equal(reads, 6);
        assert.equal(requests, 1);
    });
}
