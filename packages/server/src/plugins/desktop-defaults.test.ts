import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { InstalledPlugin, PluginAdapter, PluginInstall } from "@infinite-canvas/shared/plugins";
import { prepareDesktopComponents } from "../native-preflight.js";
import { isPreparing } from "./progress.js";
import { ensureDesktopDefaultPlugins } from "./desktop-defaults.js";

function record(id: string, name: string, enabled = true) {
    return { package: { name, version: "1.0.0", infiniteCanvas: { id, name: id, client: "client.js" } }, enabled } as InstalledPlugin;
}

function manager(records: InstalledPlugin[], failures = new Set<string>()) {
    const calls: PluginInstall[] = [];
    const adapter: Pick<PluginAdapter, "list" | "install"> = {
        list: async () => records,
        install: async (request) => {
            calls.push(request);
            if (failures.has(request.name)) throw new Error("下载失败");
            const id = request.name === "canvas-plugin-autocad" ? "autocad" : "sketchup";
            const installed = record(id, request.name);
            records.push(installed);
            return installed;
        },
    };
    return { adapter, calls };
}

test("桌面默认插件首次准备后不重复安装，并保留已有插件状态", async (t) => {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-desktop-defaults-"));
    const stateFile = path.join(directory, "desktop-plugins.json");
    const records = [record("autocad", "canvas-plugin-autocad", false)];
    const first = manager(records);
    t.after(() => rm(directory, { recursive: true, force: true }));

    await ensureDesktopDefaultPlugins(first.adapter, stateFile);
    assert.deepEqual(first.calls.map(({ name }) => name), ["canvas-plugin-sketchup"]);
    assert.equal(records.find(({ package: pkg }) => pkg.infiniteCanvas.id === "autocad")?.enabled, false);
    assert.deepEqual(JSON.parse(await readFile(stateFile, "utf8")).installed, ["autocad", "sketchup"]);

    const second = manager(records);
    await ensureDesktopDefaultPlugins(second.adapter, stateFile);
    assert.deepEqual(second.calls, []);
});

test("单个桌面默认插件安装失败不会阻止另一个插件完成，下一次只重试失败项", async (t) => {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-desktop-defaults-retry-"));
    const stateFile = path.join(directory, "desktop-plugins.json");
    const records: InstalledPlugin[] = [];
    const first = manager(records, new Set(["canvas-plugin-autocad"]));
    t.after(() => rm(directory, { recursive: true, force: true }));

    await ensureDesktopDefaultPlugins(first.adapter, stateFile);
    assert.deepEqual(first.calls.map(({ name }) => name), ["canvas-plugin-autocad", "canvas-plugin-sketchup"]);
    assert.deepEqual(JSON.parse(await readFile(stateFile, "utf8")).installed, ["sketchup"]);

    const second = manager(records);
    await ensureDesktopDefaultPlugins(second.adapter, stateFile);
    assert.deepEqual(second.calls.map(({ name }) => name), ["canvas-plugin-autocad"]);
});


test("插件目录缺失时会忽略旧状态并重新补装", async (t) => {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-desktop-defaults-missing-"));
    const stateFile = path.join(directory, "desktop-plugins.json");
    const records: InstalledPlugin[] = [];
    const first = manager(records);
    t.after(() => rm(directory, { recursive: true, force: true }));

    await ensureDesktopDefaultPlugins(first.adapter, stateFile);
    records.splice(0);
    const second = manager(records);
    await ensureDesktopDefaultPlugins(second.adapter, stateFile);
    assert.deepEqual(second.calls.map(({ name }) => name), ["canvas-plugin-autocad", "canvas-plugin-sketchup"]);
});

test("预装等待缺失插件时已就绪的另一套可以连接，退出中止并释放预装占用", async t => {
    const directory = await mkdtemp(path.join(tmpdir(), "canvas-preflight-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const controller = new AbortController();
    const { adapter } = manager([record("sketchup", "canvas-plugin-sketchup")]);
    const started = Promise.withResolvers<void>();
    adapter.install = async (_, signal) => {
        started.resolve();
        return new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }));
    };
    const mcp = { initial: Promise.resolve(true), set() {}, async connect<T>(_signal: AbortSignal, start: () => Promise<T>) { return start(); } };
    const preparing = prepareDesktopComponents(adapter, path.join(directory, "state.json"), controller.signal, {
        cad: { ...mcp, initial: Promise.resolve(false) }, sketchup: mcp,
    });
    await started.promise;
    try {
        assert.equal(isPreparing("autocad"), true);
        assert.equal(isPreparing("sketchup"), false);
    } finally {
        controller.abort();
        await preparing;
    }
    assert.equal(isPreparing("autocad"), false);
});
