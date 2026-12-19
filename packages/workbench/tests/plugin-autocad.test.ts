import assert from "node:assert/strict";
import { test } from "node:test";
import { autoCadDrawing, imageNodeDefaultSize, nodes, type CadState } from "@infinite-canvas/plugin-sdk/builtin";
import type { CanvasNodeContext, PluginContext } from "@infinite-canvas/plugin-sdk";
import { ExtensionRegistry } from "@infinite-canvas/plugin-sdk/runtime";
import { PluginScope } from "@infinite-canvas/plugin-sdk/scope";
import { createMemoryCollection, createMemoryStorage } from "./helpers/storage";
import { initializeStorage } from "../src/services/storage/runtime";
import plugin from "../../../plugins/autocad/src/plugin";

const storage = createMemoryStorage();
initializeStorage(storage);
const { CanvasSession } = await import("../src/lib/canvas/canvas-session");
const { createCanvasStore } = await import("../src/stores/canvas/use-canvas-store");
const { autoCadMethods } = await import("../src/lib/plugins/autocad");
const { cadConnected } = await import("../src/services/create/autocad");
const { useAgentRuns, createKey, bindAgentNavigation } = await import("../src/stores/use-agent-runs");

function fixture() {
    const registry = new ExtensionRegistry();
    const host = registry.createInstance({ id: "builtin", scope: new PluginScope() });
    host.register({ extensionPoints: [nodes] });
    const client = registry.createInstance({ id: "autocad", scope: new PluginScope() });
    const scope = { kind: "workspace" as const, workspaceId: "test", signal: client.signal };
    const ctx = { scope, extensions: client.extensions, capabilities: client.capabilities } as PluginContext;
    return { host, client, ctx, scope: { ...scope, kind: "project" as const, projectId: "canvas" } };
}

test("AutoCAD 节点只在支持宿主能力的桌面注册，双击不传递副本权限", async () => {
    const { host, client, ctx, scope } = fixture();
    await plugin.setup!(ctx);
    assert.equal(client.extensions.query(nodes, scope).length, 0);
    const calls: unknown[] = [];
    host.capabilities.provide(autoCadDrawing, { watch: () => () => {}, async open(input) { calls.push(input); } });
    const stop = await plugin.setup!(ctx);
    const node = client.extensions.query(nodes, scope)[0].value;
    assert.equal(node.type, "autocad:drawing");
    assert.deepEqual(node.defaultSize, imageNodeDefaultSize);
    assert.deepEqual(node.defaultSize, { width: 400, height: 282 });
    assert.equal(node.onDoubleClick!({ plugin: ctx, scope, node: { id: "copy", metadata: { drawing: "old" } } } as unknown as CanvasNodeContext), true);
    assert.deepEqual(calls, [{ nodeId: "copy", blank: undefined }]);
    if (stop) await stop();
    assert.equal(client.extensions.query(nodes, scope).length, 0);
});

test("AutoCAD 节点恢复最近换图而非最近访问，复制节点与其他画布不继承会话，关闭后退订", async t => {
    const { host, client, scope } = fixture();
    const store = createCanvasStore(createMemoryCollection(), createMemoryCollection());
    await store.getState().load();
    const canvasId = store.getState().importProject({ nodes: ["source", "copy"].map(id => ({ id, type: "autocad:drawing", title: "AutoCAD", position: { x: 0, y: 0 }, ...imageNodeDefaultSize })), connections: [] });
    await store.getState().flush(canvasId);
    const canvas = new CanvasSession({ project: store.getState().openProject(canvasId)!, store: store.getState() });
    t.after(() => canvas.close());
    for (const [id, origin, createdAt, updatedAt] of [["old", canvasId, 1, 10], ["new", canvasId, 2, 3], ["foreign", "other", 5, 8]] as const) {
        await storage.agentRecords.setItem(id, { id, createdAt, updatedAt, messages: [], items: [], title: id,
            cad: { id, name: `${id}.dwg`, origin: { canvasId: origin, nodeId: "source" } }, cadSaved: { at: createdAt, bytes: 1024 } });
    }
    const methods = autoCadMethods(() => canvas);
    host.capabilities.provide(autoCadDrawing, methods);
    const binding = { ...scope, projectId: canvasId, signal: canvas.signal };
    const api = client.capabilities.get(autoCadDrawing, binding)!;
    const states: CadState[] = [];
    const stop = api.watch({ nodeId: "source", update: state => states.push(state) });
    const copy = await new Promise<CadState>(resolve => api.watch({ nodeId: "copy", update: resolve }));
    assert.deepEqual(copy, {});
    assert.equal(states.at(-1)?.name, "new.dwg");
    cadConnected("new", true);
    useAgentRuns.setState({ statuses: { [createKey("new")]: "等待审批" } });
    assert.deepEqual(states.at(-1), { name: "new.dwg", connected: true, status: "等待审批", saved: true });
    const urls: string[] = [];
    bindAgentNavigation(url => urls.push(url));
    await api.open({ nodeId: "source" });
    assert.deepEqual(urls, ["/create?session=new"]);
    stop();
    cadConnected("new", false);
    assert.equal(states.at(-1)?.connected, true);
    const context = { scope: binding, callerId: "autocad", signal: canvas.signal, callerSignal: client.signal, bindingSignal: canvas.signal };
    await assert.rejects(methods.open({ nodeId: "missing" }, context), { code: "PLUGIN_NOT_FOUND" });
    await assert.rejects(methods.open({ nodeId: "source" }, { ...context, callerId: "other" }), { code: "PLUGIN_INACTIVE" });
});
