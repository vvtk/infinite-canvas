import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeArgs, probe, trimArgs } from "@infinite-canvas/video-runtime/plan";
import { readRecipe, videoSources } from "./recipe.ts";

const clip = { path: "/inputs/a", width: 641, height: 359, duration: 5, video: 2, audio: 3 };
test("裁剪校验区间、截断尾点并保留正确音视频轨道", () => {
    const args = trimArgs(clip, 1, 20);
    assert.equal(args[args.indexOf("-t") + 1], "4.000000");
    assert.ok(args.includes("0:2"));
    assert.ok(args.includes("0:3"));
    for (const [start, end] of [[-1, 2], [5, 6], [2, 1], [NaN, 3], [0, Infinity]]) assert.throws(() => trimArgs(clip, start, end));
});
test("合并按顺序统一尺寸并给无声片段补音轨", () => {
    const args = mergeArgs([clip, { ...clip, path: "/inputs/b", audio: undefined }]);
    assert.deepEqual(args.slice(0, 4), ["-i", "/inputs/a", "-i", "/inputs/b"]);
    const graph = args[args.indexOf("-filter_complex") + 1];
    assert.match(graph, /pad=642:360/);
    assert.match(graph, /anullsrc=r=48000:cl=stereo/);
    assert.match(graph, /concat=n=2:v=1:a=1/);
    assert.throws(() => mergeArgs([]));
    const silent = mergeArgs([{ ...clip, audio: undefined }, { ...clip, audio: undefined }]);
    assert.ok(!silent.includes("[audio]"));
});
test("探测忽略封面并按旋转及像素比例计算显示尺寸", async () => {
    let deleted = false;
    const fake = {
        ffprobe: async () => 0,
        readFile: async () => JSON.stringify({ streams: [
            { index: 0, codec_type: "video", disposition: { attached_pic: 1 } },
            { index: 2, codec_type: "video", width: 640, height: 360, sample_aspect_ratio: "2:1", side_data_list: [{ rotation: 90 }] },
        ], format: { duration: "5" } }),
        deleteFile: async () => { deleted = true; },
    };
    const result = await probe(fake as unknown as Parameters<typeof probe>[0], "clip");
    assert.deepEqual([result.width, result.height, result.video], [360, 1280, 2]);
    assert.ok(deleted);
});
test("配方拒绝重复来源及非法区间，素材支持仅存储键", () => {
    assert.equal(readRecipe({ kind: "merge", ids: ["a", "a"] }), undefined);
    assert.equal(readRecipe({ kind: "trim", ids: ["a"], range: { start: 3, end: 1 } }), undefined);
    assert.equal(videoSources([{ type: "video", metadata: { storageKey: "local" } }, { type: "image", metadata: { content: "x" } }]).length, 1);
});
