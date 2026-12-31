import assert from "node:assert/strict";
import { once } from "node:events";
import { link, lstat, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import express from "express";
import { pendingInstall, publishInstalls, finishPreflight } from "./progress.js";
import { CadClient } from "../autocad/client.js";
import { mountAutoCad } from "../autocad/service.js";
import { type connectSketchup, prepareSketchupExtension } from "../sketchup/desktop.js";
import { mountSketchup } from "../sketchup/service.js";
import { nativePreparation, prepareNativeCopy } from "../native-preparation.js";
import { nativePending, NativeError } from "../native-operation.js";
import { readDiskJson, writeDiskJson } from "../storage/records.js";

test("AutoCAD 宿主按自动化错误分类恢复，只保留受控步骤和数字编号", async () => {
    const cad = new CadClient();
    for (const [code, notStarted, retryable] of [
        ["automation", true, false], ["accessibility", true, false], ["dialog", true, false], ["applescript", true, false],
        ["busy", true, true], ["focus", true, process.platform !== "darwin"], ["focus", false, false],
    ] as const) {
        const reply = { error: code, not_started: notStarted, step: "focus", appleScriptNumber: -1728, stderr: "private.dwg" };
        Object.assign(cad, { client: { close: async () => {}, callTool: async () => ({ content: [{ type: "text", text: JSON.stringify(reply) }] }) } });
        await assert.rejects(cad.call("launch", "", {}, new AbortController().signal), (error: NativeError) => {
            assert.equal(error.code, code);
            assert.equal(error.retryable, retryable);
            assert.deepEqual(error.diagnostic, { step: "focus", appleScriptNumber: -1728 });
            assert.doesNotMatch(error.message, /private/);
            if (code === "applescript") assert.match(error.message, /-1728/);
            return true;
        });
    }
});

// 使用真实宿主路由、磁盘记录和机器锁；不探测、启动或操作本机设计软件。
for (const cad of [true, false]) {
    const app = cad ? "autocad" : "sketchup";
    test(`${app} 原生插件宿主冷启动接管、故障隔离和写入去重`, async t => {
        const cwd = await realpath(await mkdtemp(join(tmpdir(), "native-plugin-")));
        const root = join(cwd, app + "-machine");
        const id = crypto.randomUUID(), session = crypto.randomUUID();
        const name = cad ? "copy.dwg" : "copy.skp";
        const relative = join(cad ? "AutoCAD" : "SketchUp", id, name);
        const target = join(cwd, relative);
        const field = cad ? "drawing" : "model";
        await mkdir(join(cwd, cad ? "AutoCAD" : "SketchUp", id), { recursive: true });
        await writeFile(target, cad ? "AC1032" : Buffer.concat([Buffer.from("fffeff0e", "hex"), Buffer.from("SketchUp Model!", "utf16le")]));
        await writeDiskJson(join(cwd, "private", app, id + ".json"), { id, session, name, relative });
        await writeDiskJson(join(root, "pending", "other.json"), { session, model: "other", operation: "save" });
        const storage = {
            directory: cwd, read: async () => ({ value: { [cad ? "cad" : "sketchup"]: { id } } }),
            projectOperation: (run: (folders: { workingDirectory(): { cwd: string } }) => unknown) => run({ workingDirectory: () => ({ cwd }) }),
        };
        let switched = true, writes = 0;
        const client = {
            mcp: { connect: async () => ({ pid: 1, screenshot: true }) }, close: async () => {},
            async call(op: string, file: string, data: { automatic?: boolean }) {
                if (op === "launch") return;
                assert.equal(file, target);
                if (op === "open") {
                    if (switched) throw new NativeError("其他文件", "switched");
                    return;
                }
                if (op === "inspect" || op === "get_model_info") {
                    if (!writes) throw new NativeError("断线", "connection", true);
                    return "{}";
                }
                if (op === "list_layers" || op === "list_components") return [];
                if (op === "save") return ++writes;
                throw new NativeError("可能部分执行", "connection", true);
            },
        };
        const api = express();
        api.use(express.json());
        (cad ? mountAutoCad : mountSketchup)(api, storage as never, client as never, root, false);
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
        const task = pendingInstall(app, "runtime", "MCP");
        publishInstalls([task], true);
        try {
            const blocked = await send("begin");
            assert.equal(blocked.code, "installing");
            assert.equal(blocked.retryable, false);
            assert.equal(blocked.outcome, "not_started");
            assert.match(blocked.message, /连接组件正在安装，请安装完成后重试/);
        } finally { finishPreflight([task], true); }
        assert.equal((await send("begin")).code, "switched");
        switched = false;
        assert.equal((await send("begin", { attempt: 2 }))[field].id, id);
        assert.equal((await send("tool", { op: cad ? "inspect" : "get_model_info", input: cad ? { kind: "drawing" } : {} })).retryable, true);
        assert.equal((await send("begin"))[field].id, id);
        const save = { op: "save", input: {}, operationId: crypto.randomUUID() };
        assert.ok((await send("tool", save)).bytes);
        assert.ok((await send("tool", save)).bytes);
        assert.equal(writes, 1);
        const input = cad ? { name: "private-layer" } : { code: "private-script" };
        const partial = await send("tool", { op: cad ? "layer" : "eval_ruby", input, operationId: crypto.randomUUID() });
        assert.equal(partial.outcome, "unknown");
        assert.equal((await send("begin")).pending, true);
        assert.equal((await send("tool", { op: cad ? "inspect" : "get_model_info", input: cad ? { kind: "drawing" } : {} })).pending, true);
        assert.equal((await send("tool", { ...save, operationId: crypto.randomUUID() })).code, "pending");
        assert.equal(writes, 1);
        assert.ok(await readDiskJson(join(root, "pending", "other.json")));
        const log = await readFile(join(cwd, "private", "native-diagnostics.log"), "utf8");
        assert.match(log, /"result":"recovered"/);
        assert.doesNotMatch(log, /private-script|private-layer|copy\.(dwg|skp)/);
    });
}

test("SketchUp 原生插件只在首次安装、权限变更或授权失效时询问", async t => {
    const dir = await mkdtemp(join(tmpdir(), "sketchup-extension-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const plugins = join(dir, "Plugins"), receipt = join(dir, "extension-2025.json");
    const upstream = join(dir, "mcp_for_sketchup/mcp_for_sketchup");
    await mkdir(upstream, { recursive: true });
    await writeFile(join(upstream, "main.rb"), "module MCPforSketchUp\n  # Hydrate Config");
    for (const file of ["camera.rb", "guard.rb", "ic_sketchup.rb", "LICENSE", "NOTICE"]) await writeFile(join(dir, file), file);
    let prompts = 0;
    const prepare = (allow: boolean, installRuntime = false, allowInstall = false) => prepareSketchupExtension(plugins, receipt,
        async () => { prompts++; return allow; }, new AbortController().signal, () => {}, async confirm => {
            if (installRuntime) assert.equal(await confirm(), true);
            return { source: dir, assets: dir, launch: { command: "", args: [], cwd: dir } };
        }, allowInstall);
    await assert.rejects(prepare(false), /已取消/);
    assert.equal(await readDiskJson(receipt), null);
    assert.equal((await prepare(true, true)).updated, true);
    assert.equal(prompts, 2); // 首次安装运行时和扩展共用一次确认。
    const first = await readDiskJson<{ source: string; guard: string }>(receipt);
    assert.ok(first);
    await writeDiskJson(receipt, { source: first.source, guard: first.guard });
    await writeFile(join(dir, "camera.rb"), "new camera");
    assert.equal((await prepare(false, true)).updated, true);
    assert.match(await readFile(join(plugins, "ic_sketchup/main.rb"), "utf8"), /new camera/);
    assert.equal((await prepare(false)).updated, false);
    assert.equal(prompts, 2);
    const current = await readDiskJson<Record<string, unknown>>(receipt);
    await writeDiskJson(receipt, { ...current, permissionVersion: 0 });
    await assert.rejects(prepare(false), /已取消/);
    await writeDiskJson(receipt, current);
    await rm(join(plugins, "ic_sketchup.rb"));
    await assert.rejects(prepare(false), /已取消/);
    assert.equal(prompts, 4);
    assert.equal((await prepare(false, true, true)).updated, true);
    assert.equal((await prepare(false, false, true)).updated, false);
    assert.equal(prompts, 4);
    await assert.rejects(prepare(false), /已取消/);
    assert.equal(prompts, 5);
});

for (const mac of [false, true]) for (const cad of [true, false]) {
    const mode = cad ? "cad" : "sketchup";
    const app = cad ? "autocad" : "sketchup";
    test(`${app} ${mac ? "macOS" : "Windows"} 自动识别、首次准备重试与新建隔离`, async t => {
        const cwd = await realpath(await mkdtemp(join(tmpdir(), "native-prepare-")));
        const root = join(cwd, "machine");
        const source = join(cwd, cad ? "原件.dwg" : "原件.skp");
        const bytes = cad ? Buffer.from("AC1032-source") : Buffer.concat([Buffer.from("fffeff0e", "hex"), Buffer.from("SketchUp Model!", "utf16le")]);
        await writeFile(source, bytes);
        const storage = {
            directory: cwd, read: async () => ({ value: { pendingFile: mode } }),
            projectOperation: (run: (folders: { workingDirectory(): { cwd: string } }) => unknown) => run({ workingDirectory: () => ({ cwd }) }),
        };
        let active: { path: string; modified: boolean; noDocument?: boolean } = { path: source, modified: true };
        let probes = 0, created = 0, fail = true;
        const opened: string[] = [], queries: string[] = [];
        let pid = 1, cold = false;
        const env = cad ? "INFINITE_CANVAS_CAD" : "INFINITE_CANVAS_SKETCHUP";
        const assets = fileURLToPath(new URL(`../../../../apps/desktop/${app}/`, import.meta.url));
        const templateName = cad ? "blank.dwg" : mac ? "blank-2024.skp" : "blank.skp";
        const template = join(assets, templateName);
        let original = await readFile(template);
        const old = process.env[env];
        t.after(() => { if (old === undefined) delete process.env[env]; else process.env[env] = old; });
        let major = 24;
        const ready = () => ({ pid, instance: "guard-10", screenshot: true, major });
        const startFile = async (file: string) => {
            assert.notEqual(file, template);
            assert.deepEqual(await readFile(file), original);
            opened.push(file);
            cold = false;
            throw new NativeError("启动已派发，握手中断", "connection", false, !cad);
        };
        const connect: typeof connectSketchup = async (_client, _ask, _signal, _status, prepare, expected, resume, _install, macLaunch) => {
            if (cold) {
                assert.ok(macLaunch?.explicitBlank && !resume);
                const file = await prepare("2024");
                await macLaunch.sent();
                await macLaunch.sent(pid);
                await startFile(file);
            }
            if (resume && expected !== pid) throw new NativeError("实例已变化", "instance_changed");
            return { ...ready(), launched: false };
        };
        const client = {
            mcp: { connect: async (_signal: AbortSignal, start: () => Promise<unknown>) => mac && !cad ? start() : ready() }, close: async () => {},
            async call(op: string, file: string, data: { resume?: boolean; operationId: string; blank?: boolean; withFile?: boolean; adopt?: boolean }) {
                if (op === "probe") return String(cold ? 0 : pid);
                if (op === "launch") {
                    if (cold) {
                        assert.equal(data.withFile, true);
                        await startFile(file);
                    }
                    return String(pid);
                }
                if (mac && ["open", "open_request", "open_status"].includes(op)) {
                    assert.notEqual(file, source);
                    if (data.resume || op === "open_status") queries.push(data.operationId);
                    else {
                        opened.push(file);
                        if (data.blank) assert.deepEqual(await readFile(file), original);
                        if (fail) { fail = false; throw new NativeError("已派发，未确认", "connection"); }
                    }
                    if (cad) { assert.ok(!data.blank); return ""; }
                    if (data.blank && op === "open_status") assert.equal(data.adopt, true);
                    return { state: "bound", dispatched: true };
                }
                if (op === "active") { probes++; return cad ? JSON.stringify(active) : active; }
                assert.notEqual(file, source);
                if (op === "new" || op === "convert") {
                    created++;
                    assert.equal(mac, false, "Mac 空白文件不应清空或另存");
                    await writeFile(file, bytes, { flag: "wx" });
                } else if (op === "open") {
                    opened.push(file);
                    if (fail) { fail = false; throw new NativeError("忙", "busy", true); }
                } else assert.fail(op);
            },
        };
        const api = express();
        api.use(express.json());
        if (cad) mountAutoCad(api, storage as never, client as never, root, mac);
        else mountSketchup(api, storage as never, client as never, root, mac, connect);
        const server = api.listen(0, "127.0.0.1");
        await once(server, "listening");
        const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/agent/${app}`;
        t.after(async () => {
            server.closeAllConnections();
            await new Promise<void>(resolve => server.close(() => resolve()));
            await rm(cwd, { recursive: true, force: true });
        });
        let session = crypto.randomUUID();
        const post = (suffix: string, body: object) => fetch(url + suffix, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session, ...body }) });
        const send = async (operationId: string, source: string) => {
            const reader = (await post("/lock", {})).body!.pipeThrough(new TextDecoderStream()).getReader();
            try {
                const lease = (await reader.read()).value!.trim();
                const reply = await (await post("", { action: "prepare", lease, operationId, source })).json();
                assert.ok(!JSON.stringify(reply).includes(JSON.stringify(cwd).slice(1, -1)));
                return reply;
            } finally { await reader.cancel(); }
        };
        const id = crypto.randomUUID(), key = cad ? "drawing" : "model";
        assert.equal((await send(id, "auto")).code, "unsaved");
        assert.equal(opened.length, 0);
        active.modified = false;
        const prep = await readDiskJson<{ id: string }>(join(root, "preparations", `${id}.json`));
        const folder = join(cwd, cad ? "AutoCAD" : "SketchUp", prep!.id);
        await mkdir(folder);
        const interrupted = join(folder, `原件-${prep!.id.slice(0, 8)}.${cad ? "dwg" : "skp"}`);
        if (mac) {
            await writeFile(interrupted, Buffer.concat([bytes, Buffer.from("changed")]));
            assert.equal((await send(id, "auto")).code, "switched");
            assert.ok((await readFile(interrupted)).length > bytes.length);
            await rm(interrupted);
            await link(source, interrupted);
            assert.equal((await send(id, "auto")).code, "switched");
            await rm(interrupted);
            await writeFile(interrupted, bytes);
        }
        const inode = mac && (await lstat(interrupted, { bigint: true })).ino;
        if (mac) {
            const lost = await send(id, "auto");
            assert.equal(lost.code, "connection");
            assert.equal((await lstat(interrupted, { bigint: true })).ino, inode);
            assert.equal(lost.outcome, "unknown");
            pid = 2;
            assert.equal((await send(crypto.randomUUID(), "auto")).code, "instance_changed");
            pid = 1;
            active.path = "";
            const copy = (await send(crypto.randomUUID(), "auto"))[key];
            assert.ok(copy.name.startsWith("原件-"));
            assert.deepEqual(queries, [id]);
            assert.equal(opened.length, 1);
            assert.deepEqual(await readFile(opened[0]), bytes);
            const blankId = crypto.randomUUID();
            cold = true;
            process.env[env] = cwd;
            assert.equal((await send(blankId, "blank")).code, "template");
            await writeFile(join(cwd, templateName), Buffer.concat([original, bytes]));
            assert.equal((await send(blankId, "blank")).code, "template");
            assert.equal(opened.length, 1);
            process.env[env] = assets;
            const failed = await send(blankId, "blank");
            assert.equal(failed.code, "connection");
            assert.equal(failed.outcome, "unknown");
            const before = await lstat(opened[1], { bigint: true });
            const blank = (await send(crypto.randomUUID(), "auto"))[key];
            assert.notEqual(blank.id, copy.id);
            assert.equal((await send(blankId, "blank"))[key].id, blank.id);
            assert.deepEqual(queries, [id, blankId, blankId]);
            assert.equal(probes, 2);
            assert.equal(opened.length, 2);
            assert.equal((await lstat(opened[1], { bigint: true })).ino, before.ino);
            const next = (await send(crypto.randomUUID(), "blank"))[key];
            assert.notEqual(next.id, blank.id);
            assert.equal(opened.length, 3);
            assert.deepEqual(await readFile(opened[2]), original);
            assert.deepEqual(await readFile(template), original);
            assert.equal(created, 0);
            session = crypto.randomUUID();
            assert.equal((await send(crypto.randomUUID(), "auto")).code, "document_unknown");
            assert.equal(opened.length, 3);
            active.noDocument = true;
            fail = true;
            const auto = crypto.randomUUID();
            assert.equal((await send(auto, "auto")).outcome, "unknown");
            assert.deepEqual(await readFile(opened[3]), original);
            // A byte-identical replacement is still not the file originally dispatched.
            await link(opened[3], join(cwd, "held"));
            await rm(opened[3]);
            await writeFile(opened[3], original);
            assert.equal((await send(auto, "auto")).code, "switched");
            assert.equal(opened.length, 4);
            assert.deepEqual(await readFile(source), bytes);
            if (!cad) {
                session = crypto.randomUUID();
                major = 23;
                original = await readFile(join(assets, "blank.skp"));
                assert.ok((await send(crypto.randomUUID(), "blank")).model.id);
                assert.deepEqual(await readFile(opened[4]), original);
            }
            return;
        }
        assert.equal((await send(id, "auto")).code, "busy");
        active = { path: "", modified: false };
        const copy = (await send(id, "auto"))[key];
        assert.ok(copy.id && copy.name.startsWith("原件-"));
        assert.equal(opened[0], opened[1]);
        assert.deepEqual(await readFile(opened[1]), bytes);
        assert.equal(probes, 2);
        assert.equal(created, 0);
        const blank = (await send(crypto.randomUUID(), "auto"))[key];
        assert.notEqual(blank.id, copy.id);
        active.path = source;
        const request = crypto.randomUUID();
        const explicit = (await send(request, "blank"))[key];
        assert.equal((await send(request, "blank"))[key].id, explicit.id);
        assert.equal(probes, 3);
        assert.equal(created, 2);
        if (cad) {
            active.path = join(cwd, "原件.dxf");
            await writeFile(active.path, "DXF");
            const dxfId = crypto.randomUUID();
            const imported = (await send(dxfId, "auto"))[key];
            assert.equal((await send(dxfId, "auto"))[key].id, imported.id);
            assert.equal(created, 3);
            assert.equal(await readFile(join(cwd, "AutoCAD", imported.id, `${imported.id}.dxf`), "utf8"), "DXF");
        }
        assert.deepEqual(await readFile(source), bytes);
    });
}

test("原生插件需要现有文件时只选一次，跨项目或取消不重试选择器", async t => {
    const root = await mkdtemp(join(tmpdir(), "native-select-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const intent = { operationId: crypto.randomUUID(), existing: true };
    const context = { project: "owner" };
    let picks = 0;
    const pick = async () => { picks++; return "本机原件"; };
    const empty = async () => ({});
    for (let i = 0; i < 3; i++) assert.equal(await (await nativePreparation(root, intent, context)).select(empty, pick), "本机原件");
    assert.equal(picks, 1);
    await assert.rejects(nativePreparation(root, intent, { project: "other" }), { code: "invalid" });
    const cancelled = await nativePreparation(root, { operationId: crypto.randomUUID(), source: "pick" }, context);
    await assert.rejects(cancelled.select(empty, async () => ""), { code: "cancelled" });
    await assert.rejects(cancelled.select(empty, pick), { code: "cancelled" });
    assert.equal(picks, 1);
});

for (const op of ["layer", "create_layer"]) {
    test(`原生插件 ${op} 未决修改按目标隔离，晚到回执不再派发`, async t => {
        const root = await mkdtemp(join(tmpdir(), "native-late-"));
        t.after(() => rm(root, { recursive: true, force: true }));
        const store = nativePending(root, "copy", "session");
        const tickets: string[] = [];
        const verify = async () => undefined;
        const fail = async (ticket: string) => { tickets.push(ticket); throw new NativeError("断线", "connection", true); };
        const first = crypto.randomUUID(), second = crypto.randomUUID();
        await assert.rejects(store.perform(first, op, { name: "A" }, fail, verify), { code: "pending" });
        await assert.rejects(store.perform(crypto.randomUUID(), op, { name: "a" }, fail, verify), { code: "pending" });
        await assert.rejects(store.perform(second, op, { name: "B" }, fail, verify), { code: "pending" });
        await store.perform(crypto.randomUUID(), op, { name: "C" }, async () => true, verify);
        assert.equal((await store.read())?.operationId, first);
        await writeDiskJson(join(root, "acks", `${tickets[0]}.json`), { outcome: "completed", value: "done" });
        assert.equal((await store.read())?.operationId, second);
        assert.equal((await store.perform(first, op, { name: "A" }, fail, verify)).value, "done");
        await writeDiskJson(join(root, "acks", `${tickets[1]}.json`), { outcome: "not_started" });
        assert.equal(await store.read(), null);
        await store.perform(second, op, { name: "B" }, async () => true, verify);
        assert.equal(tickets.length, 2);
    });
}


test("副本准备拒绝链接目录、空白目标及额外文件，模板恢复校验摘要", async t => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "native-copy-")));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = join(root, "template.skp"), folder = join(root, "copy"), target = join(folder, "test.skp");
    await writeFile(source, "template");
    const prepare = (original?: string) => prepareNativeCopy(target, original, path => lstat(path), {});
    const digest = await prepare(source);
    assert.match(digest!, /^[a-f0-9]{64}$/);
    assert.equal(await prepare(source), digest);
    await assert.rejects(prepare(), { code: "switched" });
    await writeFile(join(folder, "existing.dwg"), "user");
    await assert.rejects(prepare(source), { code: "switched" });
    const junction = join(root, "linked");
    await symlink(folder, junction, "junction");
    await assert.rejects(prepareNativeCopy(join(junction, "test.skp"), source, path => lstat(path), {}), { code: "switched" });
});
