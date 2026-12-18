import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import localforage from "localforage";
import { z } from "zod";
import { defineCommand } from "@infinite-canvas/plugin-sdk";
import { canvasApply, canvasUndo, canvasRedo, commands, canvasSession } from "@infinite-canvas/plugin-sdk/builtin";
import { PluginScope } from "@infinite-canvas/plugin-sdk/scope";
import { getPluginErrorMessage, pluginErrorMessages, PluginError, type PluginPackage } from "@infinite-canvas/shared/plugins";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { createMemoryCollection, createMemoryStorage } from "./helpers/storage";
import { initializeStorage } from "../src/services/storage/runtime";

const adapter = createMemoryStorage();
initializeStorage(adapter);
const { CanvasSession } = await import("../src/lib/canvas/canvas-session");
const { createCanvasStore, useCanvasStore } = await import("../src/stores/canvas/use-canvas-store");
const { executeCommand } = await import("../src/lib/plugins/commands");
const { activatePlugin, deactivatePlugin, getPluginContext, setPluginCanvas } = await import("../src/lib/plugins/runtime");
const { workspaceBinding } = await import("../src/lib/plugins/registry");
const node = (id: string) => ({ id, type: "text", title: id, position: { x: 0, y: 0 }, width: 100, height: 100, metadata: {} });

async function fixture() {
    const store = createCanvasStore(createMemoryCollection(), createMemoryCollection());
    await store.getState().load();
    const id = store.getState().importProject({ nodes: [node("one")], connections: [] });
    await store.getState().flush(id);
    const session = new CanvasSession({ project: store.getState().openProject(id)!, store: store.getState() });
    const scope = { ...workspaceBinding, kind: "project" as const, projectId: id, signal: session.signal };
    setPluginCanvas(session);
    return { session, scope, store };
}

async function activate(source: string, commandId?: string) {
    const pkg: PluginPackage = { name: "canvas-plugin-command-fixture", version: "1.0.0", infiniteCanvas: {
        id: "command-fixture", name: "命令测试", client: "client.js",
    } };
    const create = URL.createObjectURL;
    URL.createObjectURL = () => `data:text/javascript,${encodeURIComponent(source)}#${crypto.randomUUID()}`;
    try { await activatePlugin(pkg, "fixture"); }
    finally { URL.createObjectURL = create; }
    return getPluginContext("command-fixture")!;
}

test("UI、Agent和插件共用同一图命令，提交一次历史并保留真实来源", async (t) => {
    const { session, scope } = await fixture();
    t.after(async () => { await deactivatePlugin("command-fixture"); setPluginCanvas(null); await session.close(); });
    const ctx = await activate("export default {};");
    const sources: unknown[] = [];
    session.on("document.committed", event => { sources.push(event.source); });
    const input = { ops: [{ type: "add_node" as const, node: node("two") }, { type: "connect_nodes" as const, connection: { id: "edge", fromNodeId: "one", toNodeId: "two" } }] };
    const ui = await executeCommand(canvasApply, input, { scope, session, source: { kind: "ui" } });
    await executeCommand(canvasUndo, undefined, { scope, session });
    const agent = await executeCommand(canvasApply, input, { scope, session, source: { kind: "agent", id: "chat" } });
    await executeCommand(canvasUndo, undefined, { scope, session });
    const plugin = await ctx.commands.execute(canvasApply, input, { scope });
    assert.deepEqual(ui.nodes, agent.nodes);
    assert.deepEqual(ui.nodes, plugin.nodes);
    assert.deepEqual(plugin.connections, ui.connections);
    assert.deepEqual(sources.filter((_, index) => index % 2 === 0), [{ kind: "ui" }, { kind: "agent", id: "chat" }, { kind: "plugin", id: "command-fixture" }]);
    assert.equal(session.getHistory().past.length, 1);
    await ctx.commands.execute(canvasUndo, undefined, { scope });
    assert.equal(session.getSnapshot().nodes.length, 1);
    await ctx.commands.execute(canvasRedo, undefined, { scope });
    assert.equal(session.getSnapshot().nodes.length, 2);
    const before = session.getSnapshot();
    await assert.rejects(ctx.commands.execute(canvasApply, { ops: [{ type: "add_node", node: node("three") }, { type: "connect_nodes", connection: { id: "bad", fromNodeId: "three", toNodeId: "missing" } }] }, { scope }));
    assert.equal(session.getSnapshot(), before);
});

test("正式会话能力直接复用快照，修改事件记录调用插件而非输入伪造身份", async (t) => {
    const { session, scope } = await fixture();
    t.after(async () => { await deactivatePlugin("command-fixture"); setPluginCanvas(null); await session.close(); });
    const ctx = await activate("export default {};");
    const api = ctx.capabilities.get(canvasSession, scope)!;
    const before = api.snapshot(undefined);
    assert.equal(api.snapshot(undefined), before);
    let source;
    session.on("document.committed", event => { source = event.source; });
    await api.transact({ ops: [{ type: "add_node", node: node("two") }] });
    assert.deepEqual(source, { kind: "plugin", id: "command-fixture" });
    assert.equal(session.getSnapshot().nodes.length, 2);
});

test("后台持有的插件会话只写入原画布，释放后拒绝旧命令", async (t) => {
    const { registerCanvas, retainCanvas } = await import("../src/lib/canvas/live-sessions");
    const first = await fixture();
    const leave = registerCanvas(first.session, () => {});
    const finish = retainCanvas(first.session.projectId);
    const ctx = await activate("export default {};");
    const second = await fixture();
    t.after(async () => { await deactivatePlugin("command-fixture"); setPluginCanvas(null); await second.session.close(); });
    leave();
    const input = { ops: [{ type: "add_node" as const, node: node("background") }] };
    await ctx.commands.execute(canvasApply, input, { scope: first.scope });
    assert.equal(first.session.getSnapshot().nodes.length, 2);
    assert.equal(second.session.getSnapshot().nodes.length, 1);
    finish();
    await first.session.close();
    await assert.rejects(ctx.commands.execute(canvasApply, input, { scope: first.scope }));
});

test("真实项目 ID 配任意信号不能授权会话写入，明确签发的画布范围可用", async (t) => {
    const { session, scope } = await fixture();
    t.after(async () => { await deactivatePlugin("command-fixture"); setPluginCanvas(null); await session.close(); });
    const ctx = await activate("export default {};");
    const forged = { ...scope, signal: new AbortController().signal };
    const before = session.getSnapshot();
    const input = { ops: [{ type: "add_node" as const, node: node("two") }] };
    assert.throws(() => ctx.capabilities.get(canvasSession, forged), { code: "PLUGIN_PROJECT_CHANGED" });
    assert.equal(ctx.commands.canExecute(canvasApply, input, { scope: forged }), false);
    await assert.rejects(ctx.commands.execute(canvasApply, input, { scope: forged }), { code: "PLUGIN_PROJECT_CHANGED" });
    assert.equal(session.getSnapshot(), before);
    const actual = ctx.canvas().scope;
    await ctx.capabilities.get(canvasSession, actual)!.transact(input);
    assert.equal(session.getSnapshot().nodes.length, 2);
});

test("异步插件命令捕获原场景，切换项目后不修改新旧画布", async (t) => {
    const first = await fixture();
    const command = defineCommand({ id: "command-fixture:delayed", scope: "project", input: z.void(), output: z.void() });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    Object.assign(globalThis, { s4Command: command, s4CommandPoint: commands, s4Gate: gate });
    const ctx = await activate('export default { contributions: [{ point: globalThis.s4CommandPoint, id: globalThis.s4Command.id, value: { command: globalThis.s4Command, title: "延迟", run: async (_, { canvas }) => { await globalThis.s4Gate; await canvas.transact([{ type: "update_node", id: "one", patch: { title: "late" } }]); } } }] };', command.id);
    const pending = ctx.commands.execute(command, undefined, { scope: first.scope });
    const rejected = assert.rejects(pending, { code: "PLUGIN_PROJECT_CHANGED" });
    const second = await fixture();
    t.after(async () => {
        await deactivatePlugin("command-fixture"); setPluginCanvas(null);
        await Promise.all([first.session.close(), second.session.close()]);
        for (const key of ["s4Command", "s4CommandPoint", "s4Gate"]) Reflect.deleteProperty(globalThis, key);
    });
    release();
    await rejected;
    assert.equal(first.session.getSnapshot().nodes[0].title, "one");
    assert.equal(second.session.getSnapshot().nodes[0].title, "one");
});

test("命令准备和输入校验回调失败受固定错误边界约束，取消后不提交", async (t) => {
    const { session, scope } = await fixture();
    t.after(async () => { setPluginCanvas(null); await session.close(); });
    const before = session.getSnapshot();
    const throwing = defineCommand({ ...canvasApply, input: z.any().transform(() => { throw new Error("private-validation"); }) });
    await assert.rejects(executeCommand(throwing, {}, { scope, session }), error => {
        assert.equal((error as { code: string }).code, "PLUGIN_OPERATION_FAILED");
        assert.equal((error as Error).message.includes("private-validation"), false);
        return true;
    });
    const controller = new AbortController();
    const cancelling = defineCommand({ ...canvasApply, input: canvasApply.input.transform(value => { controller.abort("private-reason"); return value; }) });
    await assert.rejects(executeCommand(cancelling, { ops: [{ type: "add_node", node: node("two") }] }, { scope, session, signal: controller.signal }), { code: "PLUGIN_INACTIVE" });
    assert.equal(session.getSnapshot(), before);
});

test("生成命令失败保留模型提示，内部异常仍使用固定文案", async (t) => {
    const { session, scope } = await fixture();
    t.mock.method(console, "error", () => {});
    t.after(async () => { await deactivatePlugin("command-fixture"); setPluginCanvas(null); await session.close(); });
    const ctx = await activate("export default {};");
    const command = defineCommand({ id: "command-fixture:generation-error", scope: "project", input: z.void(), output: z.void() });
    const failures = [
        new ModelExecutionError("SCRIPT_IMAGE_VIDEO_UNSUPPORTED"),
        new ModelExecutionError("MODEL_BUSY", "当前模型不接受 video/webm"),
        new Error("private-internal-detail"),
    ];
    for (const failure of failures) {
        const release = ctx.extensions.contribute(commands, { id: command.id, value: { command, title: "生成失败", run: async () => { throw failure; } } });
        try {
            await assert.rejects(executeCommand(command, undefined, { scope, session }), error => {
                assert.ok(error instanceof PluginError);
                assert.equal(error.code, "PLUGIN_OPERATION_FAILED");
                assert.equal(error.cause, failure);
                const expected = failure instanceof ModelExecutionError ? failure.message : pluginErrorMessages.PLUGIN_OPERATION_FAILED;
                assert.equal(getPluginErrorMessage(error), expected);
                assert.equal(getPluginErrorMessage(failure), expected);
                return true;
            });
        } finally { release(); }
    }
    const cancelled = new PluginError("PLUGIN_INACTIVE", { cause: failures[0] });
    assert.equal(getPluginErrorMessage(cancelled), pluginErrorMessages.PLUGIN_INACTIVE);
    const altered = new PluginError("PLUGIN_OPERATION_FAILED", { cause: failures[2] });
    altered.message = "private-mutable-message";
    assert.equal(getPluginErrorMessage(altered), pluginErrorMessages.PLUGIN_OPERATION_FAILED);
});

test("命令双方分别校验原值，同一契约被独立打包也不会串联转换", async (t) => {
    t.after(async () => {
        await deactivatePlugin("command-fixture");
        for (const key of ["s4Command", "s4CommandPoint"]) Reflect.deleteProperty(globalThis, key);
    });
    const definition = () => defineCommand({ id: "command-fixture:transform", scope: "workspace", input: z.number().transform(value => value + 1), output: z.number().transform(value => value + 1) });
    for (const shared of [true, false]) {
        const actual = definition();
        const expected = shared ? actual : definition();
        Object.assign(globalThis, { s4Command: actual, s4CommandPoint: commands });
        const ctx = await activate('export default { contributions: [{ point: globalThis.s4CommandPoint, id: globalThis.s4Command.id, value: { command: globalThis.s4Command, title: "转换", run: value => value } }] };', actual.id);
        assert.equal(await ctx.commands.execute(expected, 2, { scope: ctx.scope }), 4);
        await deactivatePlugin("command-fixture");
    }
});

test("Agent 发现只绑定原项目和原命令，换代与停用不能交付迟到输出", async (t) => {
    const { agentTools } = await import("@infinite-canvas/plugin-sdk/builtin");
    const { discoverAgentTools, callDiscoveredAgentTool } = await import("../src/lib/agent/plugin-tools");
    const { session, store } = await fixture();
    const replacement = new CanvasSession({ project: store.getState().openProject(session.projectId)!, store: store.getState() });
    const id = "agent-test:shots";
    const command = defineCommand({ id, scope: "project", input: z.object({ n: z.number().int().positive() }).strict(), output: z.object({ n: z.number() }) });
    const workspace = defineCommand({ id: "agent-test:titles", scope: "workspace", input: z.object({}).strict(), output: z.object({ title: z.string() }) });
    const pkg: PluginPackage = { name: "agent-tools-test", version: "1.0.0", infiniteCanvas: {
        id: "agent-test", name: "工具", client: "client.js",
    } };
    await activatePlugin(pkg);
    const ctx = getPluginContext("agent-test")!;
    t.after(async () => { setPluginCanvas(null); await deactivatePlugin("agent-test"); await Promise.all([session.close(), replacement.close()]); });
    ctx.extensions.contribute(commands, { id: workspace.id, value: { command: workspace, title: "读取", run: () => ({ title: "公开" }) } });
    ctx.extensions.contribute(agentTools, { id: workspace.id, value: { description: "标题", command: workspace, readOnly: true } });
    ctx.extensions.contribute(agentTools, { id, value: { description: "镜头", command } });
    let count = 0;
    const enter = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    let callSignal: AbortSignal | undefined;
    function register() {
        return ctx.extensions.contribute(commands, { id, value: { command, title: "创建", run: async (input, context) => {
            count++; callSignal = context.signal;
            if (input.n === 3) { enter.resolve(); await gate.promise; }
            return { n: input.n, private: "工作区私有数据" };
        } } });
    }
    const release = register();
    const discover = async () => (await discoverAgentTools(session.projectId)).find(row => !row.descriptor.readOnly)!.descriptor;
    assert.deepEqual((await discoverAgentTools()).map(row => row.descriptor.name), ["plugin_read_agent-test_titles"]);
    const first = await discover();
    const invoke = (n: number, binding = first.binding) => callDiscoveredAgentTool(first.name, { binding, input: { n } }, session.projectId);
    await assert.rejects(invoke(0), /INVALID_ARGUMENTS/);
    assert.deepEqual(await invoke(2), { n: 2 });
    setPluginCanvas(replacement); // 相同项目 ID，旧会话仍活跃。
    assert.throws(() => invoke(2), /UNKNOWN_TOOL/);
    const second = await discover();
    assert.notEqual(first.binding, second.binding);
    release(); register();
    assert.throws(() => invoke(2, second.binding), /UNKNOWN_TOOL/);
    const last = await discover();
    const running = assert.rejects(invoke(3, last.binding));
    await enter.promise;
    let stopped = false;
    const stop = deactivatePlugin("agent-test").then(() => { stopped = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(callSignal?.aborted, true);
    assert.equal(stopped, false);
    gate.resolve(); await Promise.all([running, stop]);
    assert.equal(count, 2);
});

test("Agent 按注册类型创建插件节点、避让并连接参考，停用后拒绝创建", async t => {
    const { nodes, imageNodeDefaultSize } = await import("@infinite-canvas/plugin-sdk/builtin");
    const { parseToolInput, compactCanvasState } = await import("@infinite-canvas/shared/canvas/tools/tools");
    const { executeCanvasAgentOps } = await import("../src/lib/canvas/canvas-agent-ops");
    const { session } = await fixture();
    t.after(async () => { await deactivatePlugin("command-fixture"); setPluginCanvas(null); await session.close(); });
    const ctx = await activate("export default {};");
    const type = "command-fixture:drawing";
    const release = ctx.extensions.contribute(nodes, { id: type, value: { type, title: "CAD", icon: null, defaultSize: imageNodeDefaultSize } });
    const ops = [{ type: "add_node" as const, nodeType: type, referenceNodeIds: ["one"], width: 1 }];
    assert.deepEqual(parseToolInput("canvas_apply_ops", { ops }), { ops });
    const filter = { types: [type] };
    assert.deepEqual(parseToolInput("canvas_get_state", filter), filter);
    await executeCanvasAgentOps(session, "画布", ops);
    const state = await executeCanvasAgentOps(session, "画布", ops);
    const [first, second] = compactCanvasState(state, filter).nodes;
    assert.equal(first.title, "CAD");
    assert.deepEqual([first.width, first.height], [400, 282]);
    assert.ok(first.position.x > 100 && second.position.x >= first.position.x + first.width);
    assert.deepEqual(state.connections.map(c => [c.fromNodeId, c.toNodeId]), [["one", first.id], ["one", second.id]]);
    assert.equal(session.getHistory().past.length, 2);
    await assert.rejects(executeCanvasAgentOps(session, "画布", [{ ...ops[0], referenceNodeIds: ["missing"] }]), /NODE_NOT_FOUND/);
    release();
    await assert.rejects(executeCanvasAgentOps(session, "画布", ops), /PLUGIN_NODE_UNAVAILABLE/);
    assert.equal(session.getSnapshot().nodes.length, 3);
});

test("切换画布中止前台插件命令，后台委派保留原会话并独立停止", async t => {
    const { defineNodeAgentCommand } = await import("@infinite-canvas/plugin-sdk");
    const { agentTools, nodes, imageNodeDefaultSize } = await import("@infinite-canvas/plugin-sdk/builtin");
    const { inlineAgentHosts } = await import("../src/lib/plugins/runtime");
    const { discoverAgentTools } = await import("../src/lib/agent/plugin-tools");
    const { session } = await fixture();
    t.after(async () => { await deactivatePlugin("command-fixture"); setPluginCanvas(null); await session.close(); });
    const ctx = await activate("export default {};");
    const type = "command-fixture:model";
    ctx.extensions.contribute(nodes, { id: type, value: { type, title: "模型", icon: null, defaultSize: imageNodeDefaultSize } });
    session.transact([{ type: "add_node", node: { ...node("su"), type } }], { source: { kind: "ui" } });
    const command = defineNodeAgentCommand("command-fixture:delegate");
    ctx.extensions.contribute(commands, { id: command.id, value: { command, title: "委派", async run(input, context) {
        return { ...await context.canvas!.runNodeAgent(input, context.signal), nodeId: input.nodeId };
    } } });
    ctx.extensions.contribute(agentTools, { id: command.id, value: { command, description: "委派" } });
    const tool = (await discoverAgentTools(session.projectId)).find(item => item.descriptor.name === "plugin_call_command-fixture_delegate")!;
    const started = Promise.withResolvers<AbortSignal>();
    inlineAgentHosts.set(session.signal, async (input, signal) => {
        assert.equal(input.nodeId, "su");
        started.resolve(signal);
        await new Promise(resolve => signal.addEventListener("abort", resolve));
        return { status: "answered", summary: "已切换" };
    });
    const running = tool.execute({ nodeId: "su", prompt: "建模" });
    const active = await started.promise;
    setPluginCanvas(null);
    assert.equal(active.aborted, true);
    await assert.rejects(running);

    const { registerCanvas } = await import("../src/lib/canvas/live-sessions");
    const { agentCallers, canvasBinding } = await import("../src/lib/plugins/runtime");
    const release = registerCanvas(session, () => {});
    t.after(release);
    setPluginCanvas(session);
    const first = new AbortController(), second = new AbortController();
    const updates: string[] = [];
    const delegated = async (thread: string, { signal }: AbortController) => {
        agentCallers.set(signal, { threadId: thread, report(callId, parts) {
            assert.equal(parts[0].kind, "tool");
            assert.deepEqual(parts[0].call.input, {});
            updates.push(`${thread}:${callId}:${parts[0].call.status}`);
        } });
        const tools = await discoverAgentTools(session.projectId, signal, canvasBinding(session));
        return tools.find(item => item.descriptor.name === tool.descriptor.name)!;
    };
    const a = await delegated("first", first), b = await delegated("second", second);
    setPluginCanvas(null);
    const entered = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    const signals = new Map<string, AbortSignal>();
    inlineAgentHosts.set(session.signal, async ({ prompt }, signal, threadId, report) => {
        assert.equal(threadId, `delegate:${prompt}`);
        const notify = (status: "running" | "done") => report?.([{ kind: "tool", call: { id: 1, name: "read", input: { private: true }, status } }]);
        notify("running");
        signals.set(prompt, signal);
        if (signals.size === 2) entered.resolve();
        await proceed.promise;
        notify("done");
        return { status: "answered", summary: prompt };
    });
    const one = a.execute({ nodeId: "su", prompt: "first" }, first.signal, "a");
    const two = b.execute({ nodeId: "su", prompt: "second" }, second.signal, "b");
    await Promise.race([entered.promise, one, two]);
    first.abort();
    assert.equal(signals.get("first")?.aborted, true);
    assert.equal(signals.get("second")?.aborted, false);
    proceed.resolve();
    await assert.rejects(one);
    assert.deepEqual(await two, { nodeId: "su", status: "answered", summary: "second" });
    assert.deepEqual(updates.sort(), ["first:a:running", "second:b:done", "second:b:running"]);
});

test("画布主 Agent 只提示可用委派，CAD 暂停后阻止 SU 使用旧图，续做保存后再建模", async t => {
    const { createCanvasTools } = await import("../src/lib/agent/canvas-tools");
    const { cadTool, sketchupTool, delegationInstructions, delegationCard } = await import("../src/lib/agent/professional-agents");
    const { useAgentStore } = await import("../src/stores/use-agent-store");
    const { nodes, agentTools, imageNodeDefaultSize } = await import("@infinite-canvas/plugin-sdk/builtin");
    const { executeCanvasAgentOps } = await import("../src/lib/canvas/canvas-agent-ops");
    const { cadDelegateCommand, cadDelegateTool } = await import("../../../plugins/cadcraft/src/commands/delegate");
    const { sketchupDelegateCommand, sketchupDelegateTool } = await import("../../../plugins/sketchup-viewer/src/commands/delegate");
    const { inlineAgentHosts } = await import("../src/lib/plugins/runtime");
    const { session } = await fixture();
    const projectId = session.projectId;
    t.after(async () => {
        useAgentStore.getState().setCanvasContext(null);
        setPluginCanvas(null);
        await Promise.all([deactivatePlugin("cadcraft"), deactivatePlugin("sketchup-viewer"), session.close()]);
    });
    const applyOps = (ops: Parameters<typeof executeCanvasAgentOps>[2] = []) => executeCanvasAgentOps(session, "户型图", ops);
    useAgentStore.getState().setCanvasContext({ signal: session.signal, snapshot: await applyOps([]), applyOps });
    assert.doesNotMatch(delegationInstructions({}), /plugin_call_/);
    for (const [type, command, tool] of [["cadcraft:drawing", cadDelegateCommand, cadDelegateTool], ["sketchup-viewer:model", sketchupDelegateCommand, sketchupDelegateTool]] as const) {
        const id = type.split(":")[0];
        await activatePlugin({ name: `canvas-plugin-${id}`, version: "1.0.0", infiniteCanvas: { id, name: id, client: "client.js" } });
        const ctx = getPluginContext(id)!;
        ctx.extensions.contribute(nodes, { id: type, value: { type, title: id, icon: null, defaultSize: imageNodeDefaultSize } });
        ctx.extensions.contribute(commands, { id: command.command.id, value: command });
        ctx.extensions.contribute(agentTools, { id: command.command.id, value: tool });
    }
    const waitingForCad = new Set<string>();
    let tools = await createCanvasTools(projectId, undefined, waitingForCad);
    const instructions = delegationInstructions(tools);
    assert.ok(instructions.includes(cadTool) && instructions.includes(sketchupTool));
    const calls: string[] = [];
    inlineAgentHosts.set(session.signal, async ({ nodeId, resume }) => {
        calls.push(nodeId);
        if (nodeId === "cad" && !resume) return { status: "paused", summary: "请补充尺寸" };
        return { status: "saved", summary: "保存成功", fileName: nodeId === "cad" ? "底图.dxf" : "模型.glb" };
    });
    const run = (name: string, input: object) => tools[name].execute!(input, { toolCallId: name, messages: [] }) as Promise<{ ok: boolean; result: { status: string; fileName?: string } }>;
    assert.ok((await run("canvas_apply_ops", { ops: [
        { type: "add_node", nodeType: "cadcraft:drawing", id: "cad", referenceNodeIds: ["one"] },
        { type: "add_node", nodeType: "sketchup-viewer:model", id: "su", referenceNodeIds: ["cad"] },
    ] })).ok);
    const paused = await run(cadTool, { nodeId: "cad", prompt: "绘图" });
    assert.ok(delegationCard({ toolName: cadTool, toolOutput: paused })?.paused);
    tools = await createCanvasTools(projectId, undefined, waitingForCad);
    const model = { nodeId: "su", prompt: "建模" };
    assert.equal((await run(sketchupTool, model)).ok, false);
    assert.deepEqual(calls, ["cad"]);
    const saved = await run(cadTool, { nodeId: "cad", prompt: "开间 3600 mm", resume: true });
    assert.equal(saved.result.fileName, "底图.dxf");
    assert.equal((await run(sketchupTool, model)).result.fileName, "模型.glb");
    assert.deepEqual(calls, ["cad", "cad", "su"]);
});
