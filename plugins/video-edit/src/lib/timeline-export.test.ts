import assert from "node:assert/strict";
import { test } from "node:test";
import { timelineArgs } from "@infinite-canvas/video-runtime/timeline-plan";
import type { TimelineAsset } from "@infinite-canvas/video-runtime/timeline";
import { addText, appendAsset, emptyTimeline } from "./timeline.ts";
import { runTimelineExport } from "./export.ts";

const video: TimelineAsset = { id: "video", slot: "video", name: "视频", kind: "video", duration: 4, width: 640, height: 360, mimeType: "video/mp4" };
const input = { path: "/inputs/video", video: 2, audio: 3 };
test("时间线导出重复片段使用独立输入并保留入点、静音和混音位置", () => {
    const timeline = appendAsset(appendAsset(emptyTimeline(), video, 0), video, 0);
    timeline.visual[0] = { ...timeline.visual[0], in: 1, out: 3, volume: 0.5 };
    timeline.visual[1].muted = true;
    const args = timelineArgs(timeline, new Map([[video.id, input]]), new Map());
    assert.deepEqual(args.slice(0, 2), ["-i", input.path]);
    const graph = args[args.indexOf("-filter_complex") + 1];
    assert.match(graph, /\[0:2\]trim=start=1\.000000:end=3\.033333/);
    assert.match(graph, /\[0:3\]atrim=start=1\.000000:end=3\.000000/);
    assert.match(graph, /volume=0\.500000/);
    assert.doesNotMatch(graph, /\[1:3\]/);
    assert.match(graph, /amix=inputs=2:duration=first:normalize=0/);
    assert.equal(args[args.indexOf("-t") + 1], "6.000000");
});
test("图片、音频和中文字幕使用补边、透明叠加和真实结束时间", () => {
    let timeline = appendAsset(emptyTimeline(), { ...video, id: "image", kind: "image", mimeType: "image/png" }, 0);
    timeline = appendAsset(timeline, { ...video, id: "audio", kind: "audio" }, 5);
    timeline = addText(timeline, 1);
    const args = timelineArgs(timeline, new Map([["image", { path: "/image.png", video: 0 }], ["audio", { path: "/sound", audio: 1 }]]), new Map([[timeline.text[0].id, "/text.png"]]));
    const graph = args[args.indexOf("-filter_complex") + 1];
    assert.match(graph, /pad=640:360/);
    assert.match(graph, /tpad=stop_mode=add:color=black:stop_duration=6\.000000/);
    assert.match(graph, /adelay=5000:all=1/);
    assert.match(graph, /gte\(t,1\.000000\)\*lt\(t,4\.000000\)/);
    assert.match(graph, /anullsrc=r=48000:cl=stereo,atrim=duration=9\.000000/);
    assert.equal(args.filter(value => value === "-loop").length, 2);
});
test("纯文字和纯音频时间线生成默认黑色画布，缺素材立即报错", () => {
    const text = addText(emptyTimeline(), 0);
    const textArgs = timelineArgs(text, new Map(), new Map([[text.text[0].id, "/text.png"]]));
    assert.match(textArgs.join(" "), /color=c=black:s=1920x1080:r=30:d=3\.000000/);
    const audio = appendAsset(emptyTimeline(), { ...video, kind: "audio" }, 0);
    assert.match(timelineArgs(audio, new Map([[video.id, { path: "/sound", audio: 0 }]]), new Map()).join(" "), /color=c=black:s=1920x1080/);
    assert.throws(() => timelineArgs(appendAsset(emptyTimeline(), video, 0), new Map(), new Map()), /素材已丢失/);
    assert.throws(() => timelineArgs(emptyTimeline(), new Map(), new Map()), /没有可导出/);
});
test("导出仅读取引用的素材一次，复用文字布局并等待交付回执", async () => {
    const timeline = addText(appendAsset(appendAsset(emptyTimeline(), video, 0), video, 0), 0);
    timeline.assets.push({ ...video, id: "unused" });
    const reads: string[] = [];
    const phases: string[] = [];
    let delivered = false;
    await runTimelineExport(timeline, new AbortController().signal, phase => phases.push(phase), {
        read: async asset => { reads.push(asset.id); return new Blob(["video"]); },
        image: async () => { throw new Error("不应转换视频"); },
        text: async (_, width, height) => { assert.deepEqual([width, height], [640, 360]); return new Blob(["png"]); },
        encode: async (_, media, overlays, signal, progress) => { assert.equal(media.size, 1); assert.equal(overlays.size, 1); assert.equal(signal.aborted, false); progress("encoding"); return new Blob(["mp4"]); },
        deliver: async () => { await Promise.resolve(); delivered = true; },
    });
    assert.deepEqual(reads, ["video"]);
    assert.deepEqual(phases, ["读取素材", "绘制字幕", "编码视频", "导入画布"]);
    assert.equal(delivered, true);
});
test("编码取消后即使返回结果，也不会调用画布导入或下载", async () => {
    const controller = new AbortController();
    let delivered = false;
    await assert.rejects(runTimelineExport(appendAsset(emptyTimeline(), video, 0), controller.signal, () => {}, {
        read: async () => new Blob(["video"]), image: async blob => blob, text: async () => new Blob(),
        encode: async () => { controller.abort(); return new Blob(["late result"]); },
        deliver: async () => { delivered = true; },
    }));
    assert.equal(delivered, false);
});
test("交付失败保留原时间线，重新导出可以成功", async () => {
    const timeline = appendAsset(emptyTimeline(), video, 0);
    let fail = true;
    const dependencies = {
        read: async () => new Blob(["video"]), image: async (blob: Blob) => blob, text: async () => new Blob(), encode: async () => new Blob(["mp4"]),
        deliver: async () => { if (fail) throw new Error("保存回执失败"); },
    };
    await assert.rejects(runTimelineExport(timeline, new AbortController().signal, () => {}, dependencies), /保存回执失败/);
    assert.equal(timeline.visual.length, 1);
    fail = false;
    await runTimelineExport(timeline, new AbortController().signal, () => {}, dependencies);
});
