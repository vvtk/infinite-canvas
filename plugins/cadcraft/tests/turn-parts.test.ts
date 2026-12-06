import assert from "node:assert/strict";
import { test } from "node:test";
import { createCadTurnParts } from "../src/agent/turn-parts";
import type { CadToolTrace } from "../src/agent/tool-trace";

const tool = (id: number): CadToolTrace => ({ id, name: "cad_read_dxf", input: { assetId: id }, status: "running" });

test("CAD 回复和工具按发生顺序保存，工具原位更新且最终答复不重复", () => {
    const parts = createCadTurnParts();
    parts.onText("先");
    parts.onText("先读素材。");
    parts.onTool(tool(1));
    const running = parts.snapshot();
    parts.onText("先读素材。确认宽度。");
    const done = { ...tool(1), status: "done" as const, output: { lineCount: 2 } };
    parts.onTool(done);
    parts.onTool(tool(2));
    const failed = { ...tool(2), status: "failed" as const, output: { error: "没有匹配的素材" } };
    parts.onTool(failed);
    parts.onText("先读素材。确认宽度。完成。\n");
    parts.finish("完成。\n已校验并交付。", "完成。\n");
    assert.deepEqual(running, [{ kind: "text", text: "先读素材。" }, { kind: "tool", call: tool(1) }]);
    assert.deepEqual(JSON.parse(JSON.stringify(parts.snapshot())), [
        { kind: "text", text: "先读素材。" },
        { kind: "tool", call: done },
        { kind: "text", text: "确认宽度。" },
        { kind: "tool", call: failed },
        { kind: "text", text: "完成。\n" },
        { kind: "text", text: "已校验并交付。" },
    ]);
});

test("CAD 停止时保留已显示的文字，并将仍在执行的卡片标为停止", () => {
    const parts = createCadTurnParts();
    parts.onText("已确认的结果。正在继续。");
    parts.onTool(tool(1));
    assert.deepEqual(parts.snapshot("stopped"), [
        { kind: "text", text: "已确认的结果。正在继续。" },
        { kind: "tool", call: { ...tool(1), status: "stopped" } },
    ]);
    const failed = parts.snapshot("failed")[1];
    assert.ok(failed.kind === "tool");
    assert.equal(failed.call.status, "failed");
});
