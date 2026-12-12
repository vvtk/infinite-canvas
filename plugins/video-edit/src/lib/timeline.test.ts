import assert from "node:assert/strict";
import { test } from "node:test";
import { outputSize, timelineDuration, visualSegments, type TimelineAsset } from "@infinite-canvas/video-runtime/timeline";
import { addText, appendAsset, emptyTimeline, exportSrt, importSrt, readTimeline, removeClip, splitClip, trimAtPlayhead } from "./timeline.ts";
import { TimelineSession } from "./session.ts";

const asset: TimelineAsset = { id: "source", slot: "file", name: "片段", kind: "video", duration: 4, width: 641, height: 359, mimeType: "video/mp4" };
test("重复素材使用独立片段，删除主轨只前移主轨", () => {
    const timeline = appendAsset(appendAsset(emptyTimeline(), asset, 0), asset, 0);
    timeline.audio.push({ ...timeline.visual[0], id: "sound", start: 5 });
    timeline.text = addText(emptyTimeline(), 6).text;
    assert.equal(timeline.assets.length, 1);
    assert.notEqual(timeline.visual[0].id, timeline.visual[1].id);
    const next = removeClip(timeline, timeline.visual[0].id);
    assert.deepEqual(visualSegments(next).map(item => item.start), [0]);
    assert.equal(next.audio[0].start, 5);
    assert.equal(next.text[0].start, 6);
    assert.equal(timelineDuration(next), 9);
});
test("分割和左右裁剪保留素材入点、音轨和文字的绝对位置", () => {
    const timeline = appendAsset(emptyTimeline(), asset, 0);
    const id = timeline.visual[0].id;
    assert.equal(splitClip(timeline, id, 0), timeline);
    assert.deepEqual(splitClip(timeline, id, 1).visual.map(clip => [clip.in, clip.out]), [[0, 1], [1, 4]]);
    assert.deepEqual(trimAtPlayhead(timeline, id, 1, "left").visual.map(clip => [clip.in, clip.out]), [[1, 4]]);
    const audio = appendAsset(timeline, { ...asset, id: "a", slot: "a", kind: "audio" }, 5);
    assert.deepEqual(splitClip(audio, audio.audio[0].id, 6).audio.map(clip => [clip.start, clip.in, clip.out]), [[5, 0, 1], [6, 1, 4]]);
});
test("新结构拒绝非法范围、错误媒体轨道和重复片段", () => {
    const timeline = appendAsset(emptyTimeline(), asset, 0);
    assert.equal(readTimeline(timeline).visual.length, 1);
    assert.throws(() => readTimeline({ ...timeline, visual: [{ ...timeline.visual[0], out: 5 }] }));
    assert.throws(() => readTimeline({ ...timeline, visual: [timeline.visual[0], timeline.visual[0]] }));
    assert.throws(() => readTimeline({ ...timeline, assets: [{ ...asset, kind: "audio" }] }));
});
test("中文字幕 SRT 往返保留毫秒、多行、次序和时间偏移", () => {
    const timeline = emptyTimeline();
    timeline.text = importSrt("1\n00:00:01,250 --> 00:00:03,500\n第一行\n第二行\n\n", 2);
    assert.equal(timeline.text[0].start, 3.25);
    assert.equal(timeline.text[0].text, "第一行\n第二行");
    const result = importSrt(exportSrt(timeline));
    assert.deepEqual(result.map(clip => [clip.start, clip.duration, clip.text]), [[3.25, 2.25, "第一行\n第二行"]]);
    assert.throws(() => importSrt("不是字幕"));
});
test("输出采用首素材显示比例、偶数尺寸和竖屏短边规格", () => {
    const timeline = appendAsset(emptyTimeline(), asset, 0);
    assert.deepEqual(outputSize(timeline), { width: 642, height: 360 });
    assert.deepEqual(outputSize({ ...timeline, aspectRatio: "9:16", resolution: "720" }), { width: 720, height: 1280 });
    assert.deepEqual(outputSize(emptyTimeline()), { width: 1920, height: 1080 });
});
test("保存串行执行，失败保留草稿并允许重试及撤销重做", async () => {
    const writes: number[] = [];
    let active = 0;
    let fail = true;
    const session = new TimelineSession(emptyTimeline(), async timeline => {
        assert.equal(active++, 0);
        await Promise.resolve();
        active--;
        if (fail) throw new Error("磁盘写入失败");
        writes.push(timeline.visual.length);
    }, new AbortController().signal);
    session.commit(appendAsset(emptyTimeline(), asset, 0));
    await assert.rejects(session.flush(), /磁盘写入失败/);
    assert.equal(session.getSnapshot().dirty, true);
    assert.equal(session.getSnapshot().timeline.visual.length, 1);
    fail = false;
    await session.flush();
    session.undo();
    await session.flush();
    session.redo();
    await session.flush();
    assert.deepEqual(writes, [1, 0, 1]);
    assert.equal(session.getSnapshot().dirty, false);
});
test("取消后的保存队列不再写入", async () => {
    const controller = new AbortController();
    let writes = 0;
    const session = new TimelineSession(emptyTimeline(), async () => { writes++; }, controller.signal);
    session.commit(appendAsset(emptyTimeline(), asset, 0));
    controller.abort();
    await assert.rejects(session.flush());
    assert.equal(writes, 0);
});
