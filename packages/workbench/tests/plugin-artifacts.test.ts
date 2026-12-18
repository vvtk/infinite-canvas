import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync } from "fflate";
import { artifactTools, readArtifact, packageFiles } from "../src/services/agent/artifacts";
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
