import assert from "node:assert/strict";
import { test } from "node:test";
import { createNodeAgentProgress, nodeProgress, type AgentPart } from "@infinite-canvas/plugin-sdk";
import { toolLabels, type CadToolTrace } from "../src/agent/tool-trace";

const tool = (id: number): CadToolTrace => ({ id, name: "cad_read_dxf", input: { assetId: id }, status: "running" });

test("CAD 节点与委派行同步真实进度，工具原位更新，最终答复独立保存", () => {
    const live: AgentPart[][] = [], delegated: AgentPart[][] = [];
    const parts = createNodeAgentProgress(toolLabels, new AbortController().signal, 100, row => live.push(row), row => delegated.push(row));
    parts.onProgress({ type: "text", text: "先" });
    parts.onProgress({ type: "text", text: "读素材。" });
    parts.onProgress({ type: "tool", name: "cad_read_dxf", id: "host", status: "running" });
    parts.onTool(tool(1));
    const running = live.at(-1)!;
    assert.equal(nodeProgress("生成中", running, "准备绘制"), "正在读取 DXF 原文…");
    assert.equal(nodeProgress("排队中", running), "排队中");
    parts.onProgress({ type: "text", text: "确认宽度。" });
    parts.onTool({ ...tool(1), status: "done", output: { lineCount: 2 } });
    parts.onTool({ ...tool(2), status: "failed", output: { error: "没有匹配的素材" } });
    parts.onProgress({ type: "text", text: "完成。" });
    const saved = parts.finish("done", "完成。");
    assert.deepEqual(saved.parts.map(part => part.kind === "text" ? part.text : part.call.status), ["先读素材。", "done", "确认宽度。", "failed"]);
    assert.deepEqual(delegated.at(-1), saved.parts);
    assert.equal(saved.round.startedAt, 100);
    assert.ok(saved.round.endedAt >= saved.round.startedAt);
    assert.equal(nodeProgress("生成中", running), "正在读取 DXF 原文…");
});

test("CAD 停止时保留已显示的文字，忽略迟到结果", () => {
    const stop = new AbortController();
    const live: AgentPart[][] = [];
    const delegated: AgentPart[][] = [];
    const parts = createNodeAgentProgress(toolLabels, stop.signal, Date.now(), row => live.push(row), row => delegated.push(row));
    parts.onProgress({ type: "text", text: "已确认的结果。正在继续。" });
    parts.onTool(tool(1));
    stop.abort();
    const last = live.at(-1)!;
    parts.onTool({ ...tool(1), status: "done" });
    parts.onProgress({ type: "text", text: "迟到" });
    assert.equal(live.at(-1), last);
    assert.equal(delegated.at(-1), last);
    assert.deepEqual(parts.finish("stopped").parts.map(part => part.kind === "text" ? part.text : part.call.status), ["已确认的结果。正在继续。", "stopped"]);
});
