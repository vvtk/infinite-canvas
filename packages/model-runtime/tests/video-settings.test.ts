import assert from "node:assert/strict";
import { test } from "node:test";
import { executeModel } from "../src/execute.ts";
import { assertVideoImageCount, assertVideoReferenceCount, matchVideoScriptRatio, normalizeVideoScriptOptions, readVideoScriptSettings } from "../src/video-settings.ts";

const source = '// @videoSettings {"resolutions":["720p","1080p"],"ratios":["16:9","9:16"],"maxSeconds":15,"modes":["reference"]}\nasync function main(params) { return { id: JSON.stringify(params.options) }; }';
const options = { seconds: "30", resolution: "480p", ratio: "1:1", size: "500x500", mode: "frames", generateAudio: true, watermark: false };

test("视频脚本读取首行 JSON 配置，不执行源码并保留现有时长声明", () => {
    assert.deepEqual(readVideoScriptSettings(source), {
        resolutions: ["720p", "1080p"], ratios: ["16:9", "9:16"], maxSeconds: 15, modes: ["reference"],
    });
    assert.equal(readVideoScriptSettings("\n // @videoMaxSeconds 10\r\nthrow new Error('不能执行')").maxSeconds, 10);
    for (const declaration of ["{", "null", '{"maxSeconds":31}', '{"resolutions":[]}', '{"ratios":["0:1"]}', '{"modes":["unknown"]}', '{"customSize":"false"}']) {
        assert.equal(readVideoScriptSettings(`// @videoSettings ${declaration}`).maxSeconds, undefined);
    }
    assert.equal(readVideoScriptSettings(`// header\n${source}`).maxSeconds, undefined);
});

test("声明的可选项统一约束请求，重算尺寸并且不修改原参数", () => {
    const normalized = normalizeVideoScriptOptions(options, source);
    assert.deepEqual(normalized, { ...options, seconds: "15", resolution: "720p", ratio: "16:9", size: "1280x720", mode: "reference" });
    assert.equal(options.seconds, "30");
    assert.deepEqual(normalizeVideoScriptOptions(normalized, source), normalized);
    assert.deepEqual(normalizeVideoScriptOptions({ ...options, seconds: "12", resolution: "1080p", ratio: "9:16" }, source), {
        ...options, seconds: "12", resolution: "1080p", ratio: "9:16", size: "1080x1920", mode: "reference",
    });
    assert.equal(normalizeVideoScriptOptions({ ...options, seconds: "2" }, source).seconds, "4");
    const ratios = readVideoScriptSettings('// @videoSettings {"ratios":["16:9","2:1"]}');
    assert.equal(matchVideoScriptRatio("1440x720", "720p", ratios), "2:1");
    assert.equal(matchVideoScriptRatio("2:1", "720p", ratios), "2:1");
    assert.equal(matchVideoScriptRatio("500x500", "720p", ratios), undefined);
});

test("自定义输入可显式开放，未声明时保持原选项", () => {
    const custom = '// @videoSettings {"resolutions":["720p"],"ratios":["16:9"],"customResolution":true,"customSize":true}';
    assert.deepEqual(normalizeVideoScriptOptions(options, custom), options);
    assert.deepEqual(normalizeVideoScriptOptions(options, ""), options);
    assert.equal(normalizeVideoScriptOptions(options, "// @videoMaxSeconds 10").seconds, "10");
    const automatic = normalizeVideoScriptOptions(options, '// @videoSettings {"ratios":["auto"]}');
    assert.equal(automatic.ratio, "auto");
    assert.equal(automatic.size, null);
});

test("脚本可声明参考图上限，未声明不限制，非法数量忽略声明", () => {
    const source = '// @videoSettings {"maxImages":6}';
    assert.deepEqual(readVideoScriptSettings(source), { maxImages: 6 });
    assert.doesNotThrow(() => assertVideoImageCount(6, source));
    assert.throws(() => assertVideoImageCount(7, source), /最多支持 6 张参考图，当前 7 张/);
    assert.doesNotThrow(() => assertVideoImageCount(7, ""));
    assert.doesNotThrow(() => assertVideoImageCount(0, '// @videoSettings {"maxImages":0}'));
    assert.throws(() => assertVideoImageCount(1, '// @videoSettings {"maxImages":0}'), /最多支持 0 张参考图/);
    for (const value of [-1, 1.5, "6"]) {
        assert.equal(readVideoScriptSettings(`// @videoSettings ${JSON.stringify({ maxImages: value })}`).maxImages, undefined);
    }
});

test("脚本可分别限制图片与视频数量，音频不受这两种数量约束", () => {
    const source = '// @videoSettings {"maxImages":10,"maxVideos":3}';
    assert.deepEqual(readVideoScriptSettings(source), { maxImages: 10, maxVideos: 3 });
    assert.doesNotThrow(() => assertVideoReferenceCount(10, 3, source));
    assert.throws(() => assertVideoReferenceCount(11, 0, source), /最多支持 10 张参考图/);
    assert.throws(() => assertVideoReferenceCount(0, 4, source), /最多支持 3 段参考视频/);
    assert.doesNotThrow(() => assertVideoReferenceCount(11, 4, ""));
    assert.doesNotThrow(() => assertVideoReferenceCount(0, 0, '// @videoSettings {"maxVideos":0}'));
    assert.throws(() => assertVideoReferenceCount(0, 1, '// @videoSettings {"maxVideos":0}'), /最多支持 0 段参考视频/);
    for (const value of [-1, 1.5, "3"]) {
        assert.equal(readVideoScriptSettings(`// @videoSettings ${JSON.stringify({ maxVideos: value })}`).maxVideos, undefined);
    }
});

test("共用执行入口拦截超量图片，自定义脚本与查询遵循同一声明", async () => {
    const source = '// @videoSettings {"maxImages":6,"maxVideos":3}\nasync function main(params) { return params.taskId ? { status: "pending" } : { id: String(params.images.length) }; }';
    const script = { id: "image-limit", name: "参考图上限", description: "", capability: "video" as const, source };
    const run = {
        call: { scriptId: script.id, script: source },
        config: { model: "test", baseUrl: "https://provider.example", apiKey: "test", systemPrompt: "", reasoningEffort: "auto" as const },
        scripts: { scripts: [script], removedBuiltinIds: [], pluginScripts: [] },
    };
    const host = {
        mapUrl: (url: string) => url,
        toBlob: async () => new Blob(),
        toDataUrl: async () => "",
        toPublicUrl: async () => "",
    };
    assert.deepEqual(await executeModel({ ...run, action: "video", inputs: async () => ({ images: Array(6).fill("image") }) }, host), { id: "6" });
    await assert.rejects(executeModel({ ...run, action: "video", inputs: async () => ({ images: Array(7).fill("image") }) }, host), /最多支持 6 张参考图/);
    assert.deepEqual(await executeModel({ ...run, action: "video", inputs: async () => ({ images: [], videos: Array(3).fill("video"), audios: Array(4).fill("audio") }) }, host), { id: "0" });
    await assert.rejects(executeModel({ ...run, action: "video", inputs: async () => ({ videos: Array(4).fill("video") }) }, host), /最多支持 3 段参考视频/);
    assert.deepEqual(await executeModel({ ...run, action: "video-query", taskId: "task", inputs: async () => ({ images: Array(7).fill("image"), videos: Array(4).fill("video") }) }, host), { status: "pending" });
});

test("共用执行入口将脚本声明应用到实际 main 参数，查询任务不受限制", async () => {
    const script = { id: "test-video-settings", name: "视频配置样例", description: "", capability: "video" as const, source };
    const run = {
        call: { scriptId: script.id, script: source },
        config: { model: "test-model", baseUrl: "https://provider.example", apiKey: "test-key", systemPrompt: "", reasoningEffort: "auto" as const },
        scripts: { scripts: [script], removedBuiltinIds: [], pluginScripts: [] },
        options,
    };
    const host = {
        mapUrl: (url: string) => url,
        toBlob: async () => new Blob(),
        toDataUrl: async () => "",
        toPublicUrl: async () => "",
    };
    const result = await executeModel({ ...run, action: "video" }, host);
    assert.ok("id" in result);
    assert.deepEqual(JSON.parse(result.id), normalizeVideoScriptOptions(options, source));
    const query = await executeModel({
        ...run, action: "video-query", options: {}, taskId: "task-1",
        call: { scriptId: script.id, script: source.split("\n")[0] + '\nasync function main(params) { if (Object.keys(params.options).length) throw new Error("查询参数被修改"); return { status: "pending" }; }' },
    }, host);
    assert.deepEqual(query, { status: "pending" });
});
