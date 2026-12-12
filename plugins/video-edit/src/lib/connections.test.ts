import assert from "node:assert/strict";
import { test } from "node:test";
import { watchConnections } from "./connections.ts";
import { canvasAssets } from "./media.ts";
import { TimelineSession } from "./session.ts";
import { emptyTimeline, readTimeline, removeClip } from "./timeline.ts";

const nodes = ["image", "video", "audio"].map(type => ({ id: type, type, title: type, position: { x: 0, y: 0 }, width: 400, height: 282, metadata: { storageKey: type } }));
const graph = (...ids: string[]) => ({ nodes, connections: ids.map(id => ({ id, fromNodeId: id.split("-")[0], toNodeId: "editor" })) });
function fixture(timeline = emptyTimeline()) {
    const session = new TimelineSession(timeline, async () => {}, new AbortController().signal);
    const reads: string[] = [];
    const sync = watchConnections(session, "editor", async ({ id, kind, name }) => {
        reads.push(id);
        return { asset: { id, slot: id, sourceId: id, kind, name, width: 400, height: 282, duration: 4, mimeType: `${kind}/test` }, file: new Blob() };
    });
    return { sync, session, reads, current: () => session.getSnapshot().timeline };
}
test("画布资产去重，多条连线按观察顺序插入，音轨起点为零", async () => {
    assert.equal(canvasAssets([...nodes, ...nodes]).length, 3);
    const { sync, current, reads } = fixture();
    void sync(graph("video"));
    void sync(graph("image", "video"));
    await sync(graph("image", "video", "audio"));
    assert.deepEqual(reads, ["video", "image", "audio"]);
    assert.deepEqual(current().visual.map(item => [item.assetId, item.out]), [["video", 4], ["image", 3]]);
    assert.equal(current().audio[0].start, 0);
});
test("删除片段后旧连线在刷新时不补回，断线保留剪辑，重新连接复用附件", async () => {
    const { sync, session, current } = fixture();
    await sync(graph("video", "image"));
    session.commit(removeClip(current(), current().visual[0].id));
    await sync(graph("image", "video"));
    const reloaded = fixture(readTimeline(current()));
    await reloaded.sync(graph("image", "video"));
    await reloaded.sync(graph());
    assert.deepEqual(reloaded.current().visual.map(item => item.assetId), ["image"]);
    await reloaded.sync(graph("video-new", "image-new"));
    assert.deepEqual(reloaded.current().visual.map(item => item.assetId), ["image", "video", "image"]);
    assert.equal(reloaded.current().assets.length, 2);
    assert.deepEqual(reloaded.reads, []);
});
test("导出中暂缓连线写入，已断开的任务不追加", async () => {
    const { sync, session, current } = fixture();
    session.setTransport({ busy: true });
    void sync(graph("video", "image"));
    await Promise.resolve();
    const done = sync(graph("image"));
    assert.equal(current().assets.length, 0);
    session.setTransport({ busy: false });
    await done;
    assert.deepEqual(current().visual.map(item => item.assetId), ["image"]);
});
