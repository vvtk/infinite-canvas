import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveResources, encodeWorkArchive, decodeWorkArchive, mapArchiveThread, type ArchiveEntry } from "@infinite-canvas/shared/work-archive";
import { collectStorageReferences } from "@infinite-canvas/shared/resource-references";
import { unzipSync } from "fflate";
import { artifactTools, saveArtifact, readArtifact, packageFiles } from "../src/services/agent/artifacts";
import { initializeStorage } from "../src/services/storage/runtime";
import { createMemoryCollection, createMemoryStorage } from "./helpers/storage";
import { persistentMessages, persistentToolInput } from "../src/services/api/agent-context";
import type { AgentArtifact } from "@infinite-canvas/shared/agent-artifact";

const data = new Map<string, unknown>();
const adapter = createMemoryStorage({ media: createMemoryCollection(data) });
initializeStorage(adapter);

test("插件宿主文件交付只发布已验证的不可变原件，隔离不同对话", async () => {
    let files: AgentArtifact[] = [];
    const controller = new AbortController();
    const { tools } = artifactTools({ threadId: "a" }, "turn", controller.signal, [], list => { files = list; });
    assert.equal(tools.artifact_register, undefined);
    const create = (content: string) => tools.artifact_create.execute!({ name: "设计.md", content }, { toolCallId: "x", messages: [] });
    await create("一"); await create("一"); await create("二");
    assert.equal(files.length, 2);
    assert.equal(await (await readArtifact(files[0])).text(), "一");
    const other = artifactTools({ threadId: "b" }, "turn", controller.signal, [], () => assert.fail());
    const result = await other.tools.artifact_package.execute!({ ids: [files[0].id] }, { toolCallId: "y", messages: [] });
    assert.equal((result as { ok: boolean }).ok, false);
    data.delete(files[0].storageKey);
    await assert.rejects(readArtifact(files[0]), /缺少/);
    controller.abort();
    await assert.rejects(async () => { await create("三"); });
    assert.equal(files.length, 2);
});

test("插件宿主打包保留同名文件并拒绝越界名称", async () => {
    const archive = await packageFiles([new File(["a"], "A.txt"), new File(["b"], "a.txt")]);
    assert.deepEqual(Object.keys(unzipSync(new Uint8Array(await archive.arrayBuffer()))), ["A.txt", "a (2).txt"]);
    await assert.rejects(packageFiles([new File([], "../a.txt")]));
});

test("插件委派和主对话共享一份归档原件，导入重映射且不携带定位凭据", async () => {
    const date = new Date().toISOString();
    const scope = { canvasId: "a", pluginId: "cadcraft" as const, nodeId: "cad", threadId: "delegate:t" };
    const file = await saveArtifact(scope, "m", new File(["v1"], "图纸.dxf"), "source", crypto.randomUUID());
    const artifact = { ...file, location: undefined };
    const thread = { id: "t", projectId: "a", title: "委派", updatedAt: date, messages: [], items: [{ id: "m", role: "user" as const, text: "绘制", artifacts: [file] }] };
    const entry: ArchiveEntry = { kind: "canvas", activeThreadId: "t", threads: [mapArchiveThread(thread, r => r.key)],
        preferences: { viewport: { x: 0, y: 0, k: 1 }, showImageInfo: false, backgroundMode: "dots" },
        document: { schemaVersion: 1, id: "a", title: "画布", createdAt: date, updatedAt: date, connections: [],
            nodes: [{ id: "cad", title: "图纸", type: "cadcraft:drawing", position: { x: 0, y: 0 }, width: 400, height: 282 }] },
        nodeDeliveries: [{ pluginId: scope.pluginId, nodeId: "cad", threads: [{ id: scope.threadId, updatedAt: 1, turns: [{ id: "m", prompt: "绘制", artifacts: [artifact] }] }] }],
    };
    const resources = [...archiveResources(entry).values()];
    assert.equal(resources.length, 1);
    assert.equal(collectStorageReferences(resources[0], "chats", "t", thread).length, 1);
    assert.equal(collectStorageReferences(resources[0], "plugin:cadcraft", "agent-history:test", entry.nodeDeliveries?.[0]).length, 1);
    const zip = await encodeWorkArchive({ entries: [entry], files: [{ resource: resources[0], blob: data.get(file.storageKey) as Blob }] });
    const copy = decodeWorkArchive(new Uint8Array(await zip.arrayBuffer()));
    assert.equal(await copy.files[0].blob.text(), "v1");
    assert.ok(!JSON.stringify(copy.entries).includes(file.location!));
    const mapped = mapArchiveThread(thread, () => "artifact:new", "b", "next").items[0].artifacts![0];
    assert.equal(mapped.storageKey, "artifact:new");
    assert.deepEqual(mapped.scope, { ...scope, canvasId: "b", threadId: "delegate:next" });
});

test("CAD 和 SketchUp 委派图片按会话读取，工具刷新保留授权，原件损坏时拒绝入库", async t => {
    const { createCanvasTools } = await import("../src/lib/agent/canvas-tools");
    const { useAgentStore } = await import("../src/stores/use-agent-store");
    const { useAssetStore } = await import("../src/stores/use-asset-store");
    const { createCreateAgentTools } = await import("../src/pages/create/create-agent-tools");
    const { initializeNetwork } = await import("../src/services/network/runtime");
    initializeNetwork({ kind: "browser", url: url => url });
    const { runSiteTool } = await import("../src/lib/agent/agent-site-tools");
    const { signal } = new AbortController();
    const snapshot = { projectId: "canvas", title: "测试", nodes: [], connections: [], selectedNodeIds: [], viewport: { x: 0, y: 0, k: 1 } };
    useAgentStore.getState().setCanvasContext({ signal, snapshot, applyOps: async () => snapshot });
    const parent = artifactTools({ canvasId: "canvas", threadId: "main" }, "turn", signal, [], () => {});
    const refresh = () => createCanvasTools("canvas", signal, new Set(), parent);
    const png = new File([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")], "底图.png", { type: "image/png" });
    const options = { toolCallId: "save", messages: [] };
    const input = { kind: "image", title: "底图" };
    const outside = createCreateAgentTools([], async () => false, [], "other", undefined,
        artifactTools({ threadId: "other" }, "turn", signal, [], () => {}).get).tools.add_asset;
    // 只模拟浏览器的解码、缩略图与网络，原件读写、去重和摘要使用真实实现。
    const globals = { window: globalThis, Image: class {
        naturalWidth = 1; naturalHeight = 1; onload?: () => void;
        set src(_url: string) { queueMicrotask(() => this.onload?.()); }
    }, createImageBitmap: async () => ({ width: 1, height: 1, close() {} }),
    document: { createElement: () => ({ getContext: () => ({ drawImage() {} }), toBlob: (done: (blob: Blob) => void) => done(png) }) } };
    Object.assign(globalThis, globals);
    t.after(() => {
        for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
        useAgentStore.getState().setCanvasContext(null);
    });
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response(png, { headers: { "X-Artifact-Name": "test.png" } }));
    for (const pluginId of ["cadcraft", "sketchup-viewer"] as const) {
        const child = await saveArtifact({ canvasId: "canvas", pluginId, nodeId: pluginId, threadId: "delegate:main" }, "m", new File([png], `${pluginId}.png`, { type: png.type }), "preview");
        const args = { ...input, artifactId: child.id };
        const before = (await refresh()).assets_add;
        assert.equal((await before.execute!(args, options) as { ok: boolean }).ok, false);
        parent.accept([child]);
        const tool = (await refresh()).assets_add;
        const run = async (params: object) => await tool.execute!(params, options) as { ok: boolean; error?: string; result?: { id: string } };
        assert.equal((await outside.execute!(args, options) as { ok: boolean }).ok, false);
        assert.equal((await run({ ...args, imageUrl: "https://example.org/a.png" })).ok, false);
        const result = await run(args);
        assert.equal(result.ok, true, result.error);
        const asset = useAssetStore.getState().assets.find(a => a.id === result.result?.id);
        assert.ok(asset?.kind === "image" && asset.data.storageKey);
        assert.equal(asset.data.sha256, child.digest);
        const saved = await adapter.images.getItem<Blob>(asset.data.storageKey);
        assert.deepEqual(await saved!.arrayBuffer(), await png.arrayBuffer());
        assert.ok(await adapter.previews.getItem(asset.data.storageKey));
        data.set(child.storageKey, new Blob([new Uint8Array(png.size)]));
        assert.equal((await run(args)).ok, false);
    }
    assert.equal(useAssetStore.getState().assets.length, 1);
    await t.test("SketchUp 图片跨工具刷新自动连线，去重后按交付 ID 区分来源", async () => {
        const { prepareCanvasAgentOps } = await import("../src/lib/canvas/canvas-agent-ops");
        const round = artifactTools({ canvasId: "canvas", threadId: "main" }, "next", signal, [], () => {});
        const tools = () => createCanvasTools("canvas", signal, new Set(), round);
        const model = (id: string, y: number) => ({ id, type: "sketchup-viewer:model" as const, title: id, position: { x: 0, y }, width: 400, height: 282 });
        let graph: import("../src/lib/canvas/canvas-agent-ops").CanvasAgentSnapshot = { ...snapshot, nodes: [model("su1", 0), model("su2", 400)] };
        let writes = 0;
        useAgentStore.getState().setCanvasContext({ signal, snapshot: graph, applyOps: async (ops = []) => {
            writes++;
            graph = prepareCanvasAgentOps(graph, ops).snapshot;
            return graph;
        } });
        const save = (nodeId: string, file = png, canvasId = "canvas") => saveArtifact({ canvasId, nodeId, pluginId: "sketchup-viewer", threadId: "delegate:main" }, "m", file, "result");
        const first = await save("su1"), second = await save("su2");
        round.accept([first, second]);
        const add = async (artifactId: string) => {
            const reply = await (await tools()).assets_add.execute!({ ...input, artifactId }, options) as { ok: boolean; result: { id: string } };
            assert.equal(reply.ok, true);
            return reply.result.id;
        };
        const assetId = await add(first.id);
        const insert = async (artifactId?: string) => (await tools()).canvas_insert_media.execute!({ assetId, artifactId, x: 1234, y: 450 }, options) as Promise<{
            ok: boolean; result: { nodeId: string; sourceNodeId: string }; error: { code: string };
        }>;
        const auto = await insert();
        assert.equal(auto.result.sourceNodeId, "su1");
        assert.deepEqual(graph.nodes.at(-1)?.position, { x: 1234, y: 450 });
        assert.equal(await add(second.id), assetId);
        assert.equal((await insert()).error.code, "ARTIFACT_SOURCE_AMBIGUOUS");
        const chosen = await insert(second.id);
        assert.equal(chosen.result.sourceNodeId, "su2");
        assert.deepEqual(graph.connections.map(e => [e.fromNodeId, e.toNodeId]), [["su1", auto.result.nodeId], ["su2", chosen.result.nodeId]]);
        const other = await save("su1", new File([png, "other"], "other.png", { type: png.type }));
        const deleted = await save("gone"), foreign = await save("su2", new File([png], "else.png", { type: png.type }), "other");
        round.accept([other, deleted, foreign]);
        for (const id of ["unauthorized", other.id]) assert.equal((await insert(id)).error.code, "ARTIFACT_IMAGE_MISMATCH");
        for (const id of [deleted.id, foreign.id]) assert.equal((await insert(id)).error.code, "SKETCHUP_SOURCE_INVALID");
        assert.equal(writes, 2);
        graph.nodes.push({ ...model("native", 800), type: "sketchup:model" });
        const native = await saveArtifact({ canvasId: "canvas", nodeId: "native", pluginId: "sketchup", threadId: "delegate:main" }, "m", png, "preview");
        const wrong = await saveArtifact({ ...native.scope, nodeId: "su1" }, "m", new File([png], "wrong.png", { type: png.type }), "preview");
        round.accept([native, wrong]);
        assert.equal(await add(native.id), assetId);
        assert.equal((await insert(native.id)).result.sourceNodeId, "native");
        assert.equal((await insert(wrong.id)).error.code, "SKETCHUP_SOURCE_INVALID");
    });
    const encoded = { ...input, imageUrl: "data:image/png;base64,AAAA" };
    for (const [name, tool] of [["assets_add", (await refresh()).assets_add], ["add_asset", outside]] as const) {
        assert.match((await tool.execute!(encoded, options) as { error: string }).error, /artifact_register/);
        assert.deepEqual(persistentToolInput(name, encoded), {});
        const messages = persistentMessages([{ role: "assistant", content: [{ type: "tool-call", toolCallId: "t", toolName: name, input: encoded }] }]);
        assert.doesNotMatch(JSON.stringify(messages), /base64/);
    }
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal((await outside.execute!({ ...input, imageUrl: "https://example.org/test.png" }, options) as { ok: boolean }).ok, true);
    assert.equal((await runSiteTool("assets_add", encoded) as { ok: boolean }).ok, true);
    assert.equal(fetch.mock.callCount(), 2);

    Object.assign(adapter, { kind: "server" });
    t.after(() => { Object.assign(adapter, { kind: "browser" }); });
    const local = artifactTools({ threadId: "local" }, "m", signal, [], () => {});
    const registered = await local.tools.artifact_register.execute!({ path: "test.png", purpose: "preview" }, options) as { id: string };
    const add = createCreateAgentTools([], async () => false, [], "local", undefined, local.get).tools.add_asset;
    const args = { ...input, artifactId: registered.id };
    assert.equal((await add.execute!(args, options) as { ok: boolean }).ok, true);
    const stored = t.mock.method(adapter.images, "getItem", async () => new Blob([new Uint8Array(png.size)]));
    assert.equal((await add.execute!(args, options) as { ok: boolean }).ok, false);
    stored.mock.restore();
    assert.equal(useAssetStore.getState().assets.length, 1);

    await t.test("SketchUp 文件卡片从原节点导入，来源失效不写图，普通文件仍按位置导入", async t => {
        Object.assign(adapter, { kind: "browser" });
        const { artifactMediaInput, requestArtifactImport, useArtifactImport } = await import("../src/stores/use-artifact-import");
        const { CanvasSession } = await import("../src/lib/canvas/canvas-session");
        const { createCanvasStore } = await import("../src/stores/canvas/use-canvas-store");
        const { registerCanvasMediaImport } = await import("../src/lib/canvas/media-import");
        const { executeCommand } = await import("../src/lib/plugins/commands");
        const { setPluginCanvas } = await import("../src/lib/plugins/runtime");
        const { workspaceBinding } = await import("../src/lib/plugins/registry");
        const { canvasImportMedia } = await import("@infinite-canvas/plugin-sdk/builtin");
        const store = createCanvasStore(createMemoryCollection(), createMemoryCollection());
        await store.getState().load();
        const position = { x: 0, y: 0 };
        const model = { id: "su", type: "sketchup-viewer:model", title: "模型", position, width: 400, height: 282 };
        const canvasId = store.getState().importProject({ nodes: [model], connections: [] });
        const session = new CanvasSession({ project: store.getState().openProject(canvasId)!, store: store.getState() });
        setPluginCanvas(session);
        const unregister = registerCanvasMediaImport(session, new Map());
        t.after(async () => { unregister(); setPluginCanvas(null); useArtifactImport.setState({ pending: undefined }); await session.close(); });
        const scope = { ...workspaceBinding, kind: "project" as const, projectId: canvasId, signal: session.signal };
        const source = { canvasId, threadId: "delegate:main", nodeId: model.id, pluginId: "sketchup-viewer" as const };
        for (const threadId of ["manual", "delegate:main"]) {
            requestArtifactImport(canvasId, png, { ...source, threadId });
            const args = artifactMediaInput(useArtifactImport.getState().pending!, session.getSnapshot().nodes, position);
            await executeCommand(canvasImportMedia, args, { scope, session, source: { kind: "ui" } });
        }
        const { nodes, connections } = session.getSnapshot();
        assert.equal(nodes.length, 3);
        assert.deepEqual(connections.map(e => [e.fromNodeId, e.toNodeId]), nodes.slice(1).map(n => [model.id, n.id]));
        const pending = useArtifactImport.getState().pending!;
        assert.throws(() => artifactMediaInput(pending, [], position), /SKETCHUP_SOURCE_INVALID/);
        assert.throws(() => artifactMediaInput(pending, [{ ...model, type: "text" }], position), /SKETCHUP_SOURCE_INVALID/);
        assert.throws(() => artifactMediaInput({ ...pending, canvasId: "other" }, nodes, position), /SKETCHUP_SOURCE_INVALID/);
        assert.deepEqual(artifactMediaInput({ ...pending, sourceScope: undefined }, nodes, position), { position, files: [png] });
    });
});
