import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveResources, encodeWorkArchive, decodeWorkArchive, mapArchiveThread, type ArchiveEntry } from "@infinite-canvas/shared/work-archive";
import { collectStorageReferences } from "@infinite-canvas/shared/resource-references";
import { unzipSync } from "fflate";
import { artifactTools, saveArtifact, readArtifact, packageFiles } from "../src/services/agent/artifacts";
import { initializeStorage } from "../src/services/storage/runtime";
import type { StorageAdapter } from "@infinite-canvas/shared/storage";
import type { AgentArtifact } from "@infinite-canvas/shared/agent-artifact";

const data = new Map<string, Blob>();
initializeStorage({ kind: "browser", media: { setItem: (key: string, file: Blob) => data.set(key, file), getItem: (key: string) => data.get(key) } } as unknown as StorageAdapter);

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
    const zip = await encodeWorkArchive({ entries: [entry], files: [{ resource: resources[0], blob: data.get(file.storageKey)! }] });
    const copy = decodeWorkArchive(new Uint8Array(await zip.arrayBuffer()));
    assert.equal(await copy.files[0].blob.text(), "v1");
    assert.ok(!JSON.stringify(copy.entries).includes(file.location!));
    const mapped = mapArchiveThread(thread, () => "artifact:new", "b", "next").items[0].artifacts![0];
    assert.equal(mapped.storageKey, "artifact:new");
    assert.deepEqual(mapped.scope, { ...scope, canvasId: "b", threadId: "delegate:next" });
});
