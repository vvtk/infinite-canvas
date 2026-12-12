import assert from "node:assert/strict";
import { test } from "node:test";
import { canCopyTrim, copyEncoder, mergeArgs, probe, trimArgs, trimCopyArgs } from "@infinite-canvas/video-runtime/plan";

const clip = { path: "/inputs/a", width: 641, height: 359, duration: 5, video: 2, audio: 3 };
const copyClip = { ...clip, width: 640, height: 360, videoCodec: "h264", audioCodec: "aac", requiresTransform: false };
test("裁剪校验区间、截断尾点并保留正确音视频轨道", () => {
    const args = trimArgs(clip, 1, 20);
    assert.equal(args[args.indexOf("-t") + 1], "4.000000");
    assert.ok(args.includes("0:2"));
    assert.ok(args.includes("0:3"));
    for (const [start, end] of [[-1, 2], [5, 6], [2, 1], [NaN, 3], [0, Infinity]]) assert.throws(() => trimArgs(clip, start, end));
});
test("兼容素材从零点开始裁剪时使用流复制", () => {
    assert.equal(canCopyTrim(copyClip, 0), true);
    assert.equal(canCopyTrim({ ...copyClip, audio: undefined, audioCodec: undefined }, 0), true);
    assert.equal(canCopyTrim({ ...copyClip, audioCodec: undefined }, 0), false);
    assert.equal(canCopyTrim(copyClip, 1), false);
    assert.equal(canCopyTrim({ ...copyClip, videoCodec: "hevc" }, 0), false);
    assert.equal(canCopyTrim({ ...copyClip, audioCodec: "mp3" }, 0), false);
    assert.equal(canCopyTrim({ ...copyClip, requiresTransform: true }, 0), false);
    const args = trimCopyArgs(copyClip, 0, 20);
    assert.equal(args[args.indexOf("-ss") + 1], "0.000000");
    assert.equal(args[args.indexOf("-t") + 1], "5.000000");
    assert.deepEqual(copyEncoder, ["-c", "copy", "-avoid_negative_ts", "make_zero", "-movflags", "+faststart"]);
    assert.ok(args.includes("0:2"));
    assert.ok(args.includes("0:3"));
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
            { index: 2, codec_type: "video", codec_name: "h264", width: 640, height: 360, sample_aspect_ratio: "2:1", side_data_list: [{ rotation: 90 }] },
            { index: 3, codec_type: "audio", codec_name: "aac" },
        ], format: { duration: "5" } }),
        deleteFile: async () => { deleted = true; },
    };
    const result = await probe(fake as unknown as Parameters<typeof probe>[0], "clip");
    assert.deepEqual([result.width, result.height, result.video, result.videoCodec, result.audio, result.audioCodec, result.requiresTransform], [360, 1280, 2, "h264", 3, "aac", true]);
    assert.ok(deleted);
});
