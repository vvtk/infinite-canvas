import assert from "node:assert/strict";
import { test } from "node:test";
import { autoCadDrawing, sketchupModel, imageNodeDefaultSize, nodes, type CadState } from "@infinite-canvas/plugin-sdk/builtin";
import type { CanvasNodeContext, PluginContext } from "@infinite-canvas/plugin-sdk";
import { ExtensionRegistry } from "@infinite-canvas/plugin-sdk/runtime";
import { PluginScope } from "@infinite-canvas/plugin-sdk/scope";
import { createMemoryCollection, createMemoryStorage } from "./helpers/storage";
import { initializeStorage } from "../src/services/storage/runtime";
import autocad from "../../../plugins/autocad/src/plugin";

import sketchup from "../../../plugins/sketchup/src/plugin";

const storage = createMemoryStorage();
initializeStorage(storage);
const { CanvasSession } = await import("../src/lib/canvas/canvas-session");
const { createCanvasStore } = await import("../src/stores/canvas/use-canvas-store");
const { nativeFileMethods } = await import("../src/lib/plugins/native-files");
const { sketchupStatus } = await import("../src/services/create/sketchup");
const { cadConnected } = await import("../src/services/create/autocad");
const { useAgentRuns, createKey, bindAgentNavigation } = await import("../src/stores/use-agent-runs");

for (const [kind, plugin, capability, type, format, title] of [
    ["cad", autocad, autoCadDrawing, "autocad:drawing", "dwg", "AutoCAD"],
    ["sketchup", sketchup, sketchupModel, "sketchup:model", "skp", "SketchUp"],
] as const) {
    const pluginId = kind === "cad" ? "autocad" : "sketchup";
    const connected = (id: string, enabled: boolean) => kind === "cad" ? cadConnected(id, enabled) : sketchupStatus(id, enabled ? "已连接" : "待核实");
    function fixture() {
        const registry = new ExtensionRegistry();
        const host = registry.createInstance({ id: "builtin", scope: new PluginScope() });
        host.register({ extensionPoints: [nodes] });
        const client = registry.createInstance({ id: pluginId, scope: new PluginScope() });
        const scope = { kind: "workspace" as const, workspaceId: "test", signal: client.signal };
        const ctx = { id: pluginId, scope, extensions: client.extensions, capabilities: client.capabilities } as PluginContext;
        return { host, client, ctx, scope: { ...scope, kind: "project" as const, projectId: "canvas" } };
    }

    test(`${title} 节点只在支持宿主能力的桌面注册，双击不传递副本权限`, async () => {
        const { host, client, ctx, scope } = fixture();
        await plugin.setup!(ctx);
        assert.equal(client.extensions.query(nodes, scope).length, 0);
        const calls: unknown[] = [];
        host.capabilities.provide(capability, { watch: () => () => {}, async action() {}, async open(input) { calls.push(input); } });
        const stop = await plugin.setup!(ctx);
        const node = client.extensions.query(nodes, scope)[0].value;
        assert.equal(node.type, type);
        assert.deepEqual(node.defaultSize, imageNodeDefaultSize);
        assert.deepEqual(node.defaultSize, { width: 400, height: 282 });
        assert.equal(node.onDoubleClick!({ plugin: ctx, scope, node: { id: "copy", type, metadata: { drawing: "old" } } } as unknown as CanvasNodeContext), true);
        assert.deepEqual(calls, [{ nodeId: "copy", blank: undefined, ...(kind === "sketchup" && { activate: undefined }) }]);
        if (stop) await stop();
        assert.equal(client.extensions.query(nodes, scope).length, 0);
    });

    test(`${title} 节点恢复最近换图而非最近访问，复制节点与其他画布不继承会话，关闭后退订`, async t => {
        const { host, client, scope } = fixture();
        const store = createCanvasStore(createMemoryCollection(), createMemoryCollection());
        await store.getState().load();
        const canvasId = store.getState().importProject({ nodes: ["source", "copy"].map(id => ({ id, type, title, position: { x: 0, y: 0 }, ...imageNodeDefaultSize })), connections: [] });
        await store.getState().flush(canvasId);
        const canvas = new CanvasSession({ project: store.getState().openProject(canvasId)!, store: store.getState() });
        t.after(() => canvas.close());
        for (const [id, origin, createdAt, updatedAt] of [["old", canvasId, 1, 10], ["new", canvasId, 2, 3], ["foreign", "other", 5, 8]] as const) {
            await storage.agentRecords.setItem(`${kind}-${id}`, { id: `${kind}-${id}`, createdAt, updatedAt, messages: [], items: [], title: id,
                [kind]: { id, name: `${id}.${format}`, origin: { canvasId: origin, nodeId: "source" } }, [`${kind}Saved`]: { at: createdAt, bytes: 1024 } });
        }
        const methods = nativeFileMethods(() => canvas, kind);
        host.capabilities.provide(capability, methods);
        const binding = { ...scope, projectId: canvasId, signal: canvas.signal };
        const api = client.capabilities.get(capability, binding)!;
        const states: CadState[] = [];
        const stop = api.watch({ nodeId: "source", update: state => states.push(state) });
        const copy = await new Promise<CadState>(resolve => api.watch({ nodeId: "copy", update: resolve }));
        assert.deepEqual(copy, {});
        assert.equal(states.at(-1)?.name, `new.${format}`);
        connected(`${kind}-new`, true);
        useAgentRuns.setState({ statuses: { [createKey(`${kind}-new`)]: "等待审批" } });
        assert.deepEqual(states.at(-1), { name: `new.${format}`, connected: true, status: "等待审批", saved: true });
        if (kind === "sketchup") {
            connected(`${kind}-new`, false);
            assert.equal(states.at(-1)?.status, "待核实");
            assert.equal(states.at(-1)?.connected, false);
            connected(`${kind}-new`, true);
        }
        const urls: string[] = [];
        bindAgentNavigation(url => urls.push(url));
        await api.open({ nodeId: "source" });
        assert.deepEqual(urls, [`/create?session=${kind}-new`]);
        stop();
        connected(`${kind}-new`, false);
        assert.equal(states.at(-1)?.connected, true);
        const context = { scope: binding, callerId: pluginId, signal: canvas.signal, callerSignal: client.signal, bindingSignal: canvas.signal };
        await assert.rejects(methods.open({ nodeId: "missing" }, context), { code: "PLUGIN_NOT_FOUND" });
        await assert.rejects(methods.open({ nodeId: "source" }, { ...context, callerId: "other" }), { code: "PLUGIN_INACTIVE" });
    });
}
