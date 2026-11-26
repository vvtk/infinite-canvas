import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const source = await readFile(new URL("../../../apps/docs/public/examples/muse-video.js", import.meta.url), "utf8");
const run = new Function(`${source}\nreturn main;`)();
const defaults = { model: "muse-video", prompt: "测试", images: [], videos: [], audios: [], options: { seconds: "30", mode: "frames", ratio: "16:9" } };

test("Muse v1 创建使用 multipart，首尾帧及音视频均通过素材工具读取", async () => {
    const requests: unknown[] = [];
    const result = await run({ ...defaults, images: ["a", "b"], videos: ["v"], audios: ["s"], utils: {
        toBlob: async () => new Blob(["media"], { type: "image/png" }),
        http: { post: async (path: string, form: FormData) => {
            requests.push(path);
            assert.equal(form.get("duration"), "10");
            for (const key of ["first_frame", "last_frame", "video[]", "audio[]"]) assert.ok(form.get(key) instanceof Blob);
            return { id: "task/1" };
        } },
    } });
    assert.deepEqual(result, { id: "task/1" });
    assert.deepEqual(requests, ["/videos"]);
});
test("Muse v1 查询由宿主轮询，完成后鉴权下载 Blob", async () => {
    const calls: string[] = [];
    const blob = new Blob(["mp4"], { type: "video/mp4" });
    const utils = { http: { get: async (path: string, options?: { responseType?: string }) => {
        calls.push(path);
        if (options) { assert.equal(options.responseType, "blob"); return blob; }
        return { status: "completed" };
    } } };
    assert.deepEqual(await run({ ...defaults, taskId: "task/1", utils }), { status: "completed", result: { blob } });
    assert.deepEqual(calls, ["/videos/task%2F1", "/videos/task%2F1/content"]);
    for (const status of ["queued", "failed", "cancelled"]) {
        const state = await run({ ...defaults, taskId: "id", utils: { http: { get: async () => ({ status }) } } });
        assert.equal(state.status, status === "queued" ? "pending" : "failed");
    }
});
