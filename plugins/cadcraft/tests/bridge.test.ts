import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { connectEditor } from "../src/editor/bridge";
import { base64, formatOf, fromBase64 } from "../src/editor/protocol";

test("CAD 文件字节往返并限定可交付格式", () => {
    const bytes = Uint8Array.from({ length: 25_000 }, (_, i) => i % 256).buffer;
    assert.deepEqual(fromBase64(base64(bytes)), bytes);
    assert.equal(formatOf("图纸.DXF"), "dxf");
    assert.equal(formatOf("图纸.svg"), "svg");
    assert.equal(formatOf("图纸.dwg"), undefined);
    assert.equal(formatOf("png"), undefined);
});

test("CAD 编辑器桥接处理就绪、成败和取消", async () => {
    const { port1, port2 } = new MessageChannel();
    const owner = new AbortController();
    const caller = new AbortController();
    try {
        let announce!: () => void;
        const ready = new Promise<void>(resolve => { announce = resolve; });
        const request = connectEditor(port1, owner.signal, event => { if (event.type === "ready") announce(); });
        await assert.rejects(request({ type: "inspect" }, caller.signal), /尚未就绪/);
        port2.postMessage({ type: "ready" });
        await ready;
        let received = once(port2, "message");
        const result = request({ type: "inspect" }, caller.signal);
        let [message] = await received;
        assert.deepEqual(message.action, { type: "inspect" });
        port2.postMessage({ type: "reply", id: message.id, value: { entities: 2 } });
        assert.deepEqual(await result, { entities: 2 });
        const bytes = Uint8Array.of(1, 2, 3).buffer;
        received = once(port2, "message");
        const opened = request({ type: "open", file: { name: "图纸.dxf", bytes } }, caller.signal);
        [message] = await received;
        assert.deepEqual(message.action, { type: "open", file: { name: "图纸.dxf", bytes } });
        port2.postMessage({ type: "reply", id: message.id, value: { index: 0 } });
        assert.deepEqual(await opened, { index: 0 });
        for (const format of ["dxf", "svg", "png", "pdf"] as const) {
            received = once(port2, "message");
            const exported = request({ type: "file", format }, caller.signal);
            [message] = await received;
            assert.deepEqual(message.action, { type: "file", format });
            port2.postMessage({ type: "reply", id: message.id, value: { bytes } });
            assert.deepEqual(await exported, { bytes });
        }
        received = once(port2, "message");
        const failed = request({ type: "file", format: "dxf" }, caller.signal);
        [message] = await received;
        port2.postMessage({ type: "reply", id: message.id, error: "导出失败" });
        await assert.rejects(failed, /导出失败/);
        const cancelled = request({ type: "inspect" }, caller.signal);
        caller.abort(new Error("已停止"));
        await assert.rejects(cancelled, /已停止/);
    } finally {
        owner.abort();
        port2.close();
    }
});
