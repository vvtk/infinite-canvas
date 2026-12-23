import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "express";
import { mountAutoCad } from "../autocad/service.js";
import { mountSketchup } from "../sketchup/service.js";
import { NativeError } from "../native-operation.js";
import { readDiskJson, writeDiskJson } from "../storage/records.js";

// 使用真实宿主路由、磁盘记录和机器锁；不探测、启动或操作本机设计软件。
for (const cad of [true, false]) {
    const app = cad ? "autocad" : "sketchup";
    test(`${app} 原生插件宿主冷启动接管、故障隔离和写入去重`, async t => {
        const cwd = await realpath(await mkdtemp(join(tmpdir(), "native-plugin-")));
        const root = join(cwd, app + "-machine");
        const legacy = join(root, "pending.json");
        const id = crypto.randomUUID(), session = crypto.randomUUID();
        const name = cad ? "copy.dwg" : "copy.skp";
        const relative = join(cad ? "AutoCAD" : "SketchUp", id, name);
        const target = join(cwd, relative);
        const field = cad ? "drawing" : "model";
        await mkdir(join(cwd, cad ? "AutoCAD" : "SketchUp", id), { recursive: true });
        await writeFile(target, cad ? "AC1032" : Buffer.concat([Buffer.from("fffeff0e", "hex"), Buffer.from("SketchUp Model!", "utf16le")]));
        await writeDiskJson(join(cwd, "private", app, id + ".json"), { id, session, name, relative });
        if (!cad) await writeDiskJson(legacy, { session, model: id, name, operation: "open" });
        await writeDiskJson(join(root, "pending", "other.json"), { session, model: "other", operation: "save" });
        const storage = {
            directory: cwd, read: async () => ({ value: { [cad ? "cad" : "sketchup"]: { id } } }),
            projectOperation: (run: (folders: { workingDirectory(): { cwd: string } }) => unknown) => run({ workingDirectory: () => ({ cwd }) }),
        };
        let switched = true, writes = 0;
        const client = {
            mcp: { connect: async () => ({ pid: 1, screenshot: true }) }, close: async () => {},
            async call(op: string, file: string, data: { automatic?: boolean }) {
                assert.equal(file, target);
                if (op === "launch") return;
                if (op === "open") {
                    assert.equal(data.automatic, true);
                    if (switched) throw new NativeError("其他文件", "switched");
                    return;
                }
                if (op === "inspect" || op === "get_model_info") throw new NativeError("断线", "connection", true);
                if (op === "save") return ++writes;
                throw new NativeError("可能部分执行", "connection", true);
            },
        };
        const api = express();
        api.use(express.json());
        (cad ? mountAutoCad : mountSketchup)(api, storage as never, client as never, root);
        const server = api.listen(0, "127.0.0.1");
        await once(server, "listening");
        const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/agent/${app}`;
        const post = (suffix: string, body: object) => fetch(url + suffix, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session, ...body }) });
        const lock = await post("/lock", {});
        const reader = lock.body!.pipeThrough(new TextDecoderStream()).getReader();
        t.after(async () => {
            await reader.cancel();
            server.closeAllConnections();
            await new Promise<void>(resolve => server.close(() => resolve()));
            await rm(cwd, { recursive: true, force: true });
        });
        const lease = (await reader.read()).value!.trim();
        const send = async (action: string, extra = {}) => (await post("", { action, lease, [field]: id, ...extra })).json();
        assert.equal((await send("begin")).code, "switched");
        if (!cad) assert.ok(await readDiskJson(legacy));
        switched = false;
        assert.equal((await send("begin", { attempt: 2 }))[field].id, id);
        if (!cad) assert.equal(await readDiskJson(legacy), null);
        assert.equal((await send("tool", { op: cad ? "inspect" : "get_model_info", input: cad ? { kind: "drawing" } : {} })).retryable, true);
        assert.equal((await send("begin"))[field].id, id);
        const save = { op: "save", input: {}, operationId: crypto.randomUUID() };
        assert.ok((await send("tool", save)).bytes);
        assert.ok((await send("tool", save)).bytes);
        assert.equal(writes, 1);
        const input = cad ? { name: "private-layer" } : { code: "private-script" };
        const partial = await send("tool", { op: cad ? "layer" : "eval_ruby", input, operationId: crypto.randomUUID() });
        assert.equal(partial.outcome, "unknown");
        assert.equal((await send("begin")).code, "pending");
        assert.ok(await readDiskJson(join(root, "pending", "other.json")));
        const log = await readFile(join(cwd, "private", "native-diagnostics.log"), "utf8");
        assert.match(log, /"result":"recovered"/);
        assert.doesNotMatch(log, /private-script|private-layer|copy\.(dwg|skp)/);
    });
}
