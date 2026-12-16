import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { geminiOmniVideoScript } from "../src/call-scripts/gemini-omni.ts";
import { readVideoScriptSettings } from "../src/video-settings.ts";

const example = await readFile(new URL("../../../apps/docs/public/examples/gemini-omni-video.js", import.meta.url), "utf8");
const defaults = {
    model: "gemini-omni-1.2-flash", prompt: "保持人物与场景一致",
    images: ["first", "second"], videos: [], audios: [],
    options: { seconds: "30", mode: "frames", size: "1920x1080" },
};

for (const [name, source] of [["内置脚本", geminiOmniVideoScript.source], ["独立示例", example]]) {
    const run = new Function(`${source}\nreturn main;`)();

    test(`Gemini Omni ${name} 使用 Videos JSON 协议，最长十五秒并保留全能参考`, async () => {
        assert.deepEqual(readVideoScriptSettings(source), { maxSeconds: 15, maxImages: 10, maxVideos: 3, modes: ["reference"] });
        for (const [seconds, expected] of [["30", "15"], ["15", "15"], ["12", "12"], [undefined, "6"]]) {
            let calls = 0;
            const result = await run({ ...defaults, options: { ...defaults.options, seconds }, utils: {
                toDataUrl: async (image: string) => `data:image/png;base64,${image === "first" ? "AA==" : "AQ=="}`,
                http: { post: async (path: string, body: Record<string, unknown>) => {
                    calls++;
                    assert.equal(path, "/videos");
                    const prompt = body.prompt as string;
                    assert.ok(prompt.startsWith(defaults.prompt + "\n\n"));
                    assert.match(prompt, /参考图 1 至 2/);
                    assert.match(prompt, /不自动将图片视为首尾帧/);
                    assert.doesNotMatch(prompt, /参考视频|参考音频/);
                    assert.deepEqual(body, {
                        model: defaults.model, prompt, seconds: expected, size: "1920x1080",
                        images: ["data:image/png;base64,AA==", "data:image/png;base64,AQ=="],
                    });
                    return { id: "task-1" };
                } },
            } });
            assert.deepEqual(result, { id: "task-1" });
            assert.equal(calls, 1);
        }
    });

    test(`Gemini Omni ${name} 查询一次，兼容各结果链接、状态及业务包装`, async () => {
        const url = "https://provider.example/result.mp4";
        const completed = { status: "completed", result: { url } };
        for (const [state, expected] of [
            [{ status: "queued" }, { status: "pending" }],
            [{ status: "in_progress" }, { status: "pending" }],
            [{ status: "failed", error: { message: "上游失败原因" } }, { status: "failed", message: "上游失败原因" }],
            [{ status: "cancelled", message: "任务取消" }, { status: "failed", message: "任务取消" }],
            ...[{ video_url: url }, { result_url: url }, { url }, { content: { video_url: url } }, { content: { url } }]
                .map(state => [state, completed]),
        ]) {
            for (const payload of [state, { code: 0, data: state }, { code: "0", data: state }]) {
                let calls = 0;
                const result = await run({ ...defaults, images: Array(11).fill("image"), videos: Array(4).fill("video"), options: {}, taskId: "task/1", utils: {
                    http: { get: async (path: string) => {
                        calls++;
                        assert.equal(path, "/videos/task%2F1");
                        return payload;
                    } },
                } });
                assert.deepEqual(result, expected);
                assert.equal(calls, 1);
            }
        }
    });

    test(`Gemini Omni ${name} 完成但无链接时下载 content Blob`, async () => {
        const video = new Blob(["video"], { type: "video/mp4" });
        const calls: string[] = [];
        const result = await run({ ...defaults, taskId: "task/1", options: {}, utils: {
            http: { get: async (path: string, options?: unknown) => {
                calls.push(path);
                if (path.endsWith("/content")) {
                    assert.deepEqual(options, { responseType: "blob" });
                    return video;
                }
                return { code: 0, data: { status: "completed" } };
            } },
        } });
        assert.deepEqual(result, { status: "completed", result: video });
        assert.deepEqual(calls, ["/videos/task%2F1", "/videos/task%2F1/content"]);
    });

    test(`Gemini Omni ${name} 三种参考使用独立 Data URL 数组，保留原提示与素材用途`, async () => {
        const prompt = "镜头快速推近，参考图1的人物按参考视频1的动作起舞，按参考音频1的节奏剪辑";
        const media: Record<string, string> = { image: "image/png", video: "video/mp4", audio: "audio/mpeg" };
        const result = await run({ ...defaults, prompt, images: ["image"], videos: ["video"], audios: ["audio"], utils: {
            toDataUrl: async (source: string) => `data:${media[source]};base64,AA==`,
            http: { post: async (path: string, body: Record<string, unknown>) => {
                assert.equal(path, "/videos");
                assert.deepEqual(body.images, ["data:image/png;base64,AA=="]);
                assert.deepEqual(body.videos, ["data:video/mp4;base64,AA=="]);
                assert.deepEqual(body.audios, ["data:audio/mpeg;base64,AA=="]);
                const text = body.prompt as string;
                assert.ok(text.startsWith(prompt + "\n\n"));
                for (const rule of [/不改变原意/, /跨帧连续性/, /参考图 1 至 1/, /参考视频 1 至 1/, /参考音频 1 至 1/, /声音与画面同步/]) {
                    assert.match(text, rule);
                }
                assert.doesNotMatch(text, /输出无声视频/);
                return { code: "0", data: { id: "mixed" } };
            } },
        } });
        assert.deepEqual(result, { id: "mixed" });
    });

    test(`Gemini Omni ${name} 接受十张图片和三段视频，超量在读取和请求之前拒绝`, async () => {
        let reads = 0;
        let requests = 0;
        const utils = {
            toDataUrl: async (source: string) => { reads++; return `data:${source === "video" ? "video/mp4" : "image/png"};base64,AA==`; },
            http: { post: async (_: string, body: { images: string[]; videos: string[] }) => {
                requests++;
                assert.equal(body.images.length, 10);
                assert.equal(body.videos.length, 3);
                return { id: "max-references" };
            } },
        };
        assert.deepEqual(await run({ ...defaults, images: Array(10).fill("image"), videos: Array(3).fill("video"), utils }), { id: "max-references" });
        assert.equal(reads, 13);
        assert.equal(requests, 1);
        await assert.rejects(run({ ...defaults, images: Array(11).fill("image"), utils }), /最多支持 10 张参考图/);
        await assert.rejects(run({ ...defaults, images: [], videos: Array(4).fill("video"), utils }), /最多支持 3 段参考视频/);
        assert.equal(reads, 13);
        assert.equal(requests, 1);
    });

    test(`Gemini Omni ${name} 拒绝非 MP4 和类型不符的原件，不发送请求`, async () => {
        const utils = {
            toDataUrl: async (source: string) => source,
            http: { post: async () => assert.fail("无效素材不能发送请求") },
        };
        for (const [media, error] of [
            [{ videos: ["data:video/webm;base64,AA=="] }, /请使用 MP4/],
            [{ videos: ["data:image/png;base64,AA=="] }, /格式与类型不符/],
            [{ audios: ["data:image/png;base64,AA=="] }, /格式与类型不符/],
            [{ images: ["broken-data"] }, /格式与类型不符/],
        ] as const) {
            await assert.rejects(run({ ...defaults, images: [], ...media, utils }), error);
        }
    });

    test(`Gemini Omni ${name} 无素材不提交空数组，保留默认尺寸与无声补充要求`, async () => {
        for (const audios of [[], ["audio"]]) {
            await run({ ...defaults, images: [], audios, options: { generateAudio: false }, utils: {
                toDataUrl: async () => "data:audio/wav;base64,AA==",
                http: { post: async (_: string, body: Record<string, unknown>) => {
                    const text = body.prompt as string;
                    assert.ok(text.startsWith(defaults.prompt + "\n\n"));
                    assert.match(text, /输出无声视频/);
                    assert.doesNotMatch(text, /参考图 1|参考视频 1/);
                    assert.equal(text.includes("参考音频 1"), audios.length > 0);
                    assert.equal("images" in body, false);
                    assert.equal("videos" in body, false);
                    assert.equal("audios" in body, audios.length > 0);
                    assert.equal(body.size, "1280x720");
                    assert.equal(body.seconds, "6");
                    return { code: 0, data: { id: "silent" } };
                } },
            } });
        }
    });

    test(`Gemini Omni ${name} 业务失败保留原始报错及 cause，HTTP 错误继续向上传递`, async () => {
        for (const payload of [{ error: { message: "上游原始错误" } }, { error: "上游原始错误" }, { code: 1, message: "上游原始错误" }]) {
            for (const taskId of [undefined, "task/1"]) {
                const response = async () => payload;
                await assert.rejects(run({ ...defaults, images: [], taskId, utils: { http: { get: response, post: response } } }), (error: Error) => {
                    assert.equal(error.message, "上游原始错误");
                    assert.deepEqual(error.cause, { data: { message: "上游原始错误" } });
                    return true;
                });
            }
        }
        const error = new Error("Network Error");
        await assert.rejects(run({ ...defaults, images: [], utils: { http: { post: async () => { throw error; } } } }), received => received === error);
    });
}
