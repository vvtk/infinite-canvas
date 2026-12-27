import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { z } from "zod";
import { defineCommand } from "@infinite-canvas/plugin-sdk";
import { agentTools, commands, nodes } from "@infinite-canvas/plugin-sdk/builtin";
import { PLUGIN_API_VERSION, PluginError, type InstalledPlugin, type PluginAdapter } from "@infinite-canvas/shared/plugins";
import { canvasToolError } from "@infinite-canvas/shared/canvas/tools/errors";
import { parseToolInput } from "@infinite-canvas/shared/canvas/tools/tools";
import { createMemoryStorage } from "./helpers/storage";
import { initializeStorage } from "../src/services/storage/runtime";
import { initializePlugins } from "../src/services/plugins/runtime";
import { initializeModels, models } from "../src/services/api/models/runtime";
import { usePluginStore } from "../src/stores/use-plugin-store";

initializeStorage(createMemoryStorage());
const command = defineCommand({ id: "install-fixture:read", scope: "workspace", input: z.object({}), output: z.object({ ready: z.boolean() }) });
const fixture = { agentTools, commands, nodes, command };
Object.assign(globalThis, { installToolFixture: fixture });
const source = `const { agentTools, commands, nodes, command } = globalThis.installToolFixture;
export default { contributions: [
    { point: commands, id: command.id, value: { command, title: '读取', run: () => ({ ready: true }) } },
    { point: agentTools, id: command.id, value: { command, description: '安装后读取', readOnly: true } },
    { point: nodes, id: 'install-fixture:drawing', value: { type: 'install-fixture:drawing', title: '测试图纸', icon: null, defaultSize: { width: 400, height: 282 } } },
] };`;
const record = (): InstalledPlugin => ({
    package: { name: "canvas-plugin-install-fixture", version: "1.0.0", description: "安装测试", infiniteCanvas: { id: "install-fixture", name: "测试图纸", client: "client.js" } },
    registry: "https://private.invalid/index.json?secret=hidden", enabled: false, installedAt: "",
});
let installed: InstalledPlugin[] = [];
const unused = async () => { throw new Error("UNUSED"); };
const adapter: PluginAdapter = {
    list: async () => installed,
    config: async () => ({ registry: "https://plugins.invalid/index.json" }),
    index: async () => ({ version: 1, plugins: [{ name: record().package.name, title: "测试图纸", versions: {
        "1.0.0": { host: "*", pluginApi: PLUGIN_API_VERSION, tarball: "private.tgz", integrity: "hidden" },
        "2.0.0": { host: "*", pluginApi: PLUGIN_API_VERSION + 1, tarball: "private.tgz", integrity: "hidden" },
    } }] }),
    install: async (request, signal) => {
        signal?.throwIfAborted();
        const next = record();
        if (request.version !== "latest") next.package.version = request.version;
        installed = [next];
        return next;
    },
    enable: async (id, enabled) => { installed = installed.map(item => item.package.infiniteCanvas.id === id ? { ...item, enabled } : item); },
    remove: async () => { installed = []; },
    source: async () => source,
    configure: unused, inspectPackage: unused, installPackage: unused, asset: unused,
};
initializePlugins(adapter);
initializeModels({ generateText: unused, generateImages: unused, generateAudio: unused, createVideoTask: unused, queryVideoTask: unused, fetchText: unused, searchWeb: unused });
const { refreshPlugins } = await import("../src/lib/plugins/manager");
const { runPluginInstallTool } = await import("../src/lib/agent/plugin-install-tools");
const { createCanvasTools, executeCanvasTool } = await import("../src/lib/agent/canvas-tools");
const { useAgentStore } = await import("../src/stores/use-agent-store");
const { runTextAgent } = await import("../src/services/api/text-agent");
const createObjectURL = URL.createObjectURL;
URL.createObjectURL = () => `data:text/javascript,${encodeURIComponent(source)}#${crypto.randomUUID()}`;
beforeEach(async () => {
    installed = [];
    await refreshPlugins();
    const controller = new AbortController();
    const snapshot = { projectId: "install-test", title: "测试", nodes: [], connections: [], selectedNodeIds: [], viewport: { x: 0, y: 0, k: 1 } };
    useAgentStore.getState().setCanvasContext({ signal: controller.signal, snapshot, applyOps: async () => snapshot });
});
after(async () => {
    installed = [];
    await refreshPlugins();
    useAgentStore.getState().setCanvasContext(null);
    URL.createObjectURL = createObjectURL;
    Reflect.deleteProperty(globalThis, "installToolFixture");
});

test("插件查询返回兼容版本与安装状态，不泄露下载配置，离线仍能查看已安装插件", async t => {
    installed = [record()];
    await refreshPlugins();
    const result = await runPluginInstallTool("canvas_list_plugins", { keyword: "图纸" });
    assert.equal(result.available?.[0].latest, "1.0.0");
    assert.equal(result.installed?.[0].enabled, false);
    assert.doesNotMatch(JSON.stringify(result), /hidden|private|tarball|integrity|registry/);
    assert.deepEqual((await runPluginInstallTool("canvas_list_plugins", { keyword: "其他" })).available, []);
    t.mock.method(adapter, "index", async () => { throw new PluginError("PLUGIN_DOWNLOAD_FAILED"); });
    const offline = await runPluginInstallTool("canvas_list_plugins", {});
    assert.equal(offline.installed?.length, 1);
    assert.equal(offline.marketError, new PluginError("PLUGIN_DOWNLOAD_FAILED").message);
});

test("画布安装工具等待启用与加载，重复安装复用原版本，指定版本可更新", async t => {
    const install = t.mock.method(adapter, "install");
    const result = await executeCanvasTool("canvas_install_plugin", { name: record().package.name }, "install-test") as { status: string; nodeTypes: unknown[] };
    assert.equal(result.status, "active");
    assert.deepEqual(result.nodeTypes, [{ type: "install-fixture:drawing", title: "测试图纸" }]);
    assert.equal(usePluginStore.getState().states["install-fixture"].status, "active");
    await runPluginInstallTool("canvas_install_plugin", { name: record().package.name });
    assert.equal(install.mock.callCount(), 1);
    const update = await runPluginInstallTool("canvas_install_plugin", { name: record().package.name, version: "1.1.0" });
    assert.equal(update.version, "1.1.0");
    assert.equal(install.mock.callCount(), 2);
});

test("插件安装失败保留具体错误，停止或切换画布后不继续安装", async t => {
    const install = t.mock.method(adapter, "install", async () => { throw new PluginError("PLUGIN_INCOMPATIBLE"); });
    const tools = await createCanvasTools("install-test");
    const result = await tools.canvas_install_plugin.execute!({ name: record().package.name }, { toolCallId: "install", messages: [] });
    assert.deepEqual(result, { ok: false, error: canvasToolError(new PluginError("PLUGIN_INCOMPATIBLE")) });
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(runPluginInstallTool("canvas_install_plugin", { name: record().package.name }, controller.signal), { name: "AbortError" });
    useAgentStore.getState().setCanvasContext(null);
    await assert.rejects(executeCanvasTool("canvas_install_plugin", { name: record().package.name }, "install-test"), /CANVAS_CHANGED/);
    assert.equal(install.mock.callCount(), 1);
    assert.throws(() => parseToolInput("canvas_install_plugin", { name: " " }));
    assert.throws(() => parseToolInput("canvas_install_plugin", { name: "x", registry: "https://untrusted.invalid/index.json" }));
});

test("插件启动失败不能被报告为安装成功", async t => {
    t.mock.method(URL, "createObjectURL", () => `data:text/javascript,throw new Error('startup failed')#${crypto.randomUUID()}`);
    await assert.rejects(runPluginInstallTool("canvas_install_plugin", { name: record().package.name }), { code: "PLUGIN_LOAD_FAILED" });
    assert.equal(usePluginStore.getState().states["install-fixture"].status, "failed");
});

test("插件下载中途停止会传递取消信号，不启用迟到返回的插件", async t => {
    const started = Promise.withResolvers<AbortSignal>();
    const gate = Promise.withResolvers<void>();
    t.mock.method(adapter, "install", async (_request, signal) => {
        started.resolve(signal!);
        await gate.promise;
        return record();
    });
    const enable = t.mock.method(adapter, "enable");
    const controller = new AbortController();
    const pending = executeCanvasTool("canvas_install_plugin", { name: record().package.name }, "install-test", controller.signal);
    const active = await started.promise;
    controller.abort();
    assert.equal(active.aborted, true);
    gate.resolve();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(enable.mock.callCount(), 0);
});

test("模型工具循环安装后在下一步发现并执行插件工具，同时保留联网搜索", async t => {
    let step = 0;
    t.mock.method(models, "fetchText", async (_config, _protocol, _url, init) => {
        const body = JSON.parse(String(init?.body));
        const names = body.tools.map((entry: { function: { name: string } }) => entry.function.name);
        assert.ok(names.includes("web_search"));
        const name = step === 0 ? "canvas_install_plugin" : "plugin_read_install-fixture_read";
        if (step === 0) assert.ok(!names.includes("plugin_read_install-fixture_read"));
        else assert.ok(names.includes("plugin_read_install-fixture_read"));
        const delta = step < 2 ? { tool_calls: [{ index: 0, id: `call-${step}`, type: "function", function: {
            name, arguments: JSON.stringify(step === 0 ? { name: record().package.name } : {}),
        } }] } : { content: "安装后调用成功" };
        const finish_reason = step++ < 2 ? "tool_calls" : "stop";
        const chunk = (value: unknown) => `data: ${JSON.stringify({ id: `chat-${step}`, object: "chat.completion.chunk", created: 0, model: "test", ...value })}\n\n`;
        return new Response(chunk({ choices: [{ index: 0, delta, finish_reason: null }] }) +
            chunk({ choices: [{ index: 0, delta: {}, finish_reason }], usage: { prompt_tokens: 10, completion_tokens: 5 } }) + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    });
    const tools = await createCanvasTools("install-test");
    const results: unknown[] = [];
    const result = await runTextAgent("chat-completions", {
        capability: "text", script: "", config: { model: "test", baseUrl: "https://model.invalid", apiKey: "test", systemPrompt: "", reasoningEffort: "auto", agentSettings: { webSearch: true } },
        tools, messages: [{ role: "user", content: "安装并读取插件" }],
        prepareAgentTools: async active => { Object.assign(active, await createCanvasTools("install-test")); },
        onAgentEvent: event => { if (event.type === "tool-result") results.push(event.output); },
    });
    assert.equal(step, 3);
    assert.equal(result.text, "安装后调用成功");
    assert.deepEqual(results.at(-1), { ok: true, result: { ready: true } });
});

test("桌面 Agent 安装沿用单一任务 ID，等插件启用并加载后才完成", async t => {
    const { useInstallStore } = await import("../src/stores/use-install-store");
    const install = t.mock.method(adapter, "install");
    const previous = globalThis.window;
    Object.assign(globalThis, { window: { canvasDesktop: {} } });
    t.after(() => {
        if (previous) globalThis.window = previous;
        else Reflect.deleteProperty(globalThis, "window");
        useInstallStore.getState().setOpen(false);
    });
    useInstallStore.getState().setOpen(true);
    await runPluginInstallTool("canvas_install_plugin", { name: record().package.name });
    const { tasks } = useInstallStore.getState();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].id, install.mock.calls[0].arguments[2]);
    assert.equal(tasks[0].status, "completed");
    assert.equal(usePluginStore.getState().states["install-fixture"].status, "active");
});
