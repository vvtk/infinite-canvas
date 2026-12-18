import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { defineCommand } from "../src/commands";
import { canvasInsertAsset, canvasApply, canvasRedo, canvasSelect, canvasSession, canvasSnapshotSchema, canvasUndo, canvasViewport, commands, models } from "../src/builtin";
import { ExtensionRegistry, PluginScope, contribute, type ScopeBinding } from "../src/runtime/index";
import { readonlySnapshot } from "../src/readonly-snapshot";
import type { CanvasSnapshot } from "../src/canvas";
import type { ModelsCapability, PluginCommand } from "../src/types";

const binding = (scope: PluginScope, project = false): ScopeBinding => ({ kind: project ? "project" : "workspace", workspaceId: "workspace", ...(project ? { projectId: "project" } : {}), signal: scope.signal });
const document = () => ({ projectId: "project", revision: 0, nodes: [{ id: "node", type: "text", title: "文本", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { prompt: "初始" } }], connections: [], selection: { nodeIds: [], connectionId: null }, viewport: { x: 0, y: 0, k: 1 }, canUndo: false, canRedo: false });

test("公开命令只含稳定身份、作用域与schema，冻结描述并拒绝混入实现", () => {
    const definition = { id: "example:rename", scope: "project" as const, input: z.object({ title: z.string() }), output: z.object({ changed: z.boolean() }) };
    const command = defineCommand(definition);
    assert.ok(Object.isFrozen(command));
    assert.equal(command.input, definition.input);
    assert.equal(command.output, definition.output);
    definition.id = "example:changed";
    assert.equal(command.id, "example:rename");
    assert.throws(() => defineCommand({ ...definition, run: () => {} } as never));
    assert.throws(() => defineCommand({ ...definition, id: "without-namespace" }));
    assert.throws(() => defineCommand({ ...definition, input: {} } as never));
});

test("命令实现通过统一目录登记，无画布的工作区可发现，旧run签名外壳不再接受", () => {
    const registry = new ExtensionRegistry();
    const host = registry.createInstance({ id: "builtin", scope: new PluginScope() });
    host.register({ extensionPoints: [commands] });
    const command = defineCommand({ id: "example:work", scope: "workspace", input: z.string(), output: z.number() });
    const implementation: PluginCommand<string, number> = { command, title: "工作区操作", enabled: (input, context) => input.length > 0 && context.canvas === null, run: (input) => input.length };
    assert.equal(commands.scope, "application");
    assert.equal(commands.schema.safeParse(implementation).success, true);
    assert.equal(commands.schema.safeParse({ id: command.id, title: "旧入口", locations: ["canvas.toolbar"], run: () => {} }).success, false);
    const plugin = registry.createInstance({ id: "example", scope: new PluginScope() });
    plugin.register({ contributions: [contribute(commands, { id: command.id, value: implementation })] });
    const entries = registry.query({ ...commands }, binding(new PluginScope()));
    assert.equal(entries[0].id, command.id);
    assert.equal(entries[0].value.command.id, command.id);
    assert.equal(entries[0].value.run, implementation.run);
});

test("画布公共命令复用纯文档操作schema，图修改与选区视口以一个输入提交", () => {
    const input = { ops: [{ type: "update_node", id: "node", patch: { title: "更新" } }], selection: { nodeIds: ["node"], connectionId: null }, viewport: { x: 20, y: 30, k: 1 } };
    assert.deepEqual(canvasApply.input.parse(input), input);
    assert.equal(canvasApply.input.safeParse({ ops: [...input.ops, { type: "unknown" }] }).success, false);
    assert.equal(canvasApply.input.safeParse({ ops: input.ops, selection: { nodeIds: "node", connectionId: null } }).success, false);
    assert.equal(canvasApply.input.safeParse({ ops: [{ type: "run_generation", nodeId: "node" }] }).success, false);
    assert.equal(canvasSelect.input.safeParse(input.selection).success, true);
    assert.equal(canvasViewport.input.safeParse(input.viewport).success, true);
    for (const k of [0, -1, Infinity, Number.NaN]) {
        assert.equal(canvasViewport.input.safeParse({ ...input.viewport, k }).success, false);
        assert.equal(canvasApply.input.safeParse({ ...input, viewport: { ...input.viewport, k } }).success, false);
    }
    for (const command of [canvasApply, canvasUndo, canvasRedo, canvasSelect, canvasViewport]) {
        assert.equal(command.scope, "project");
        assert.equal(command.output, canvasSnapshotSchema);
    }
    assert.equal(canvasUndo.input.safeParse(undefined).success, true);
    assert.equal(canvasRedo.input.safeParse(undefined).success, true);
});

test("正式画布能力保留缓存快照身份，普通浅冻结结果仍与提供者可写数据隔离", async () => {
    const registry = new ExtensionRegistry();
    let current: CanvasSnapshot = readonlySnapshot(document());
    const host = registry.createInstance({ id: "builtin", scope: new PluginScope() });
    host.capabilities.provide(canvasSession, { snapshot: () => current, transact: () => current, undo: () => current, redo: () => current, select: () => {}, viewport: () => {}, flush: async () => {} });
    const caller = new PluginScope();
    assert.throws(() => registry.getCapability(canvasSession, binding(caller)), { code: "PLUGIN_CONTRACT_MISMATCH" });
    const handle = registry.getCapability(canvasSession, binding(caller, true), caller)!;
    assert.equal(handle.snapshot(undefined), current);
    assert.equal(handle.snapshot(undefined), handle.snapshot(undefined));
    const shallow = Object.freeze(document());
    current = shallow;
    const detached = handle.snapshot(undefined);
    assert.notEqual(detached, shallow);
    shallow.nodes[0].metadata.prompt = "外部修改";
    assert.equal(detached.nodes[0].metadata!.prompt, "初始");
    assert.ok(Object.isFrozen(detached.nodes[0].metadata));
    await caller.close();
    assert.throws(() => handle.snapshot(undefined), { code: "PLUGIN_SCOPE_CLOSED" });
});

test("工作区模型契约无需画布，单对象调用保留本次取消与流式回调", async () => {
    const registry = new ExtensionRegistry();
    const invocation = new AbortController();
    const deltas: string[] = [];
    const task = { token: crypto.randomUUID(), workId: "scene" };
    let receivedSignal: AbortSignal | undefined;
    const implementation: ModelsCapability = {
        listModels: () => [{ value: "configured", label: "已配置模型" }], defaultModel: () => "configured",
        generateImage: async () => ({ images: ["image"] }), generateVideo: async () => ({ url: "video", mimeType: "video/mp4" }),
        submitVideo: async (input) => { assert.equal(input.workId, task.workId); return { kind: "accepted", handle: task }; },
        registerAgentArtifacts: async ({ messageId }) => { assert.equal(messageId, "turn"); return []; },
        getAgentSession: async () => ({ nativeLabel: "Codex · 模型", missing: true, codex: { models: ["模型"], effort: "high" } }),
        setCodexSession: async ({ selection }) => { assert.deepEqual(selection, { model: "模型", effort: "xhigh" }); },
        archiveAgentSession: async ({ threadId }) => { assert.equal(threadId, "history"); },
        getTextAgentSettings: () => ({ reasoningEffort: "auto", gemini: false }),
        setTextAgentSettings: async ({ model, patch }) => {
            assert.equal(model, "configured");
            assert.deepEqual(patch, { contextWindow: undefined });
        },
        runTextAgent: async ({ tools, signal, history, onDelta, compactContext, context }) => {
            if (compactContext) {
                assert.equal(context?.summary, "旧摘要");
                assert.deepEqual(tools, {});
                return { text: "", compaction: { summary: "新摘要", keptTurns: 2 } };
            }
            assert.equal(signal, invocation.signal);
            assert.equal(history?.[0].content, "上次回复");
            assert.ok(tools.read.inputSchema.safeParse({}).success);
            assert.deepEqual(await tools.read.execute({}, signal!), { ok: true, result: "图纸" });
            onDelta?.("正在读图");
            return { text: "读图完成" };
        },
        generateText: async (input, context) => { receivedSignal = input.signal; assert.equal(context.scope.projectId, undefined); input.onDelta?.("增量"); return { text: input.prompt }; },
    };
    const host = registry.createInstance({ id: "builtin", scope: new PluginScope() });
    host.capabilities.provide(models, implementation);
    const handle = registry.getCapability(models, binding(new PluginScope()))!;
    assert.equal(handle.listModels({})[0].value, "configured");
    assert.equal(handle.defaultModel({ capability: "text" }), "configured");
    const target = { nodeId: "cad", threadId: "history" };
    assert.deepEqual(await handle.registerAgentArtifacts({ ...target, messageId: "turn" }), []);
    assert.equal(models.methods.registerAgentArtifacts.input.safeParse({ ...target, messageId: "turn", storageKey: "foreign" }).success, false);
    assert.deepEqual(await handle.getAgentSession(target), { nativeLabel: "Codex · 模型", missing: true, codex: { models: ["模型"], effort: "high" } });
    const selection = { model: "模型", effort: "xhigh" } as const;
    await handle.setCodexSession({ ...target, selection });
    for (const invalid of [{ groupId: "other" }, { nativeThreadId: "other" }, { directoryId: "other" }, { effort: "invalid" }]) {
        assert.equal(models.methods.setCodexSession.input.safeParse({ ...target, selection: { ...selection, ...invalid } }).success, false);
    }
    assert.equal(models.methods.archiveAgentSession.input.safeParse({ nodeId: "cad" }).success, false);
    await handle.archiveAgentSession({ nodeId: "cad", threadId: "history" });
    assert.deepEqual(await handle.submitVideo({ prompt: "镜头", workId: task.workId }), { kind: "accepted", handle: task });
    assert.deepEqual(await handle.generateText({ prompt: "问题", signal: invocation.signal, onDelta: (text) => { deltas.push(text); } }), { text: "问题" });
    assert.equal(receivedSignal, invocation.signal);
    assert.deepEqual(deltas, ["增量"]);
    assert.deepEqual(await handle.runTextAgent({
        prompt: "读图", signal: invocation.signal, history: [{ role: "assistant", content: "上次回复" }],
        onDelta: text => deltas.push(text),
        tools: { read: { description: "读图", inputSchema: z.object({}), execute: async () => ({ ok: true, result: "图纸" }) } },
    }), { text: "读图完成" });
    assert.deepEqual(deltas, ["增量", "正在读图"]);
    assert.deepEqual(handle.getTextAgentSettings({ model: "configured" }), { reasoningEffort: "auto", gemini: false });
    await handle.setTextAgentSettings({ model: "configured", patch: { contextWindow: undefined } });
    assert.deepEqual(await handle.runTextAgent({ prompt: "", tools: {}, context: { summary: "旧摘要" }, compactContext: true }), {
        text: "", compaction: { summary: "新摘要", keptTurns: 2 },
    });
    assert.equal(models.methods.runTextAgent.input.safeParse({ prompt: "问题", tools: {} }).success, false);
    assert.equal(models.methods.runTextAgent.input.safeParse({ prompt: "问题", tools: {}, compactContext: true, history: [
        { role: "user", content: "看这张图", references: [{ storageKey: "image:floorplan" }] },
    ] }).success, true);
    assert.equal(models.methods.runTextAgent.input.safeParse({ prompt: "问题", tools: {}, compactContext: true, history: [
        { role: "user", content: "看这张图", references: [{ storageKey: "" }] },
    ] }).success, false);
    assert.equal(models.methods.runTextAgent.input.safeParse({
        prompt: "问题", tools: { read: { description: "读图", inputSchema: {}, execute: () => {} } },
    }).success, false);
    assert.equal(models.methods.generateText.input.safeParse("旧多参数调用").success, false);
    assert.equal(models.methods.generateText.input.safeParse({ prompt: "问题", signal: {} }).success, false);
});

test("画布flush通过正式能力跟踪，调用者停止等待保存真实结束", async (context) => {
    context.mock.method(console, "error", () => {});
    const registry = new ExtensionRegistry();
    const current = readonlySnapshot(document());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const host = registry.createInstance({ id: "builtin", scope: new PluginScope() });
    host.capabilities.provide(canvasSession, { snapshot: () => current, transact: () => current, undo: () => current, redo: () => current, select: () => {}, viewport: () => {}, flush: () => gate });
    const caller = new PluginScope();
    const handle = registry.getCapability(canvasSession, binding(caller, true), caller)!;
    const pending = assert.rejects(handle.flush(undefined), { code: "PLUGIN_SCOPE_CLOSED" });
    let closed = false;
    const closing = caller.close().then(() => { closed = true; });
    await Promise.resolve();
    assert.equal(closed, false);
    release();
    await Promise.all([pending, closing]);
    assert.equal(closed, true);
});

test("画布资产插入校验文件格式与原件引用", () => {
    const accepts = (kind: string, format: string, storageKey = "file:1") => canvasInsertAsset.input.safeParse({
        position: { x: 0, y: 0 }, asset: { kind, format, storageKey, title: "素材", bytes: 8, width: 0, height: 0, mimeType: "application/octet-stream" },
    }).success;
    for (const [kind, format] of [["cad", "dxf"], ["sketchup", "skp"], ["sketchup", "glb"], ["psd", "psd"]]) {
        assert.ok(accepts(kind, format));
        assert.ok(!accepts(kind, format, ""));
    }
    assert.ok(!accepts("cad", "dwg"));
    assert.ok(!accepts("psd", "glb"));
});

test("同节点修改按序执行，取消中间项不放行后项，其他节点独立", async () => {
    const { createNodeAgentQueue } = await import("../src/node-agent");
    const enqueue = createNodeAgentQueue();
    const active = new AbortController();
    const cancel = new AbortController();
    const first = enqueue(active.signal);
    const second = enqueue(cancel.signal);
    const third = enqueue(active.signal);
    const other = createNodeAgentQueue()(active.signal);
    const events: string[] = [];
    const waiting = third.wait().then(() => events.push("third"));
    const cancelled = second.wait().finally(second.release);
    cancel.abort();
    await assert.rejects(cancelled, { name: "AbortError" });
    await other.wait();
    other.release();
    await first.wait();
    assert.deepEqual(events, []);
    first.release();
    await waiting;
    assert.deepEqual(events, ["third"]);
    third.release();
});
