import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { traceCadTools, type CadToolTrace } from "../src/agent/tool-trace";

test("读取素材原文的工具卡片仅记录范围和行数", async () => {
    const signal = new AbortController().signal;
    const trace: CadToolTrace[] = [];
    const { tools } = traceCadTools({ prompt: "读素材", tools: {
        cad_read_dxf: { description: "读取", inputSchema: z.any(), async execute() {
            return { ok: true, result: { lines: [{ line: 3, text: "raw-dxf", ending: "\r\n" }] } };
        } },
    } }, signal, event => trace.push(event));
    const result = await tools.cad_read_dxf.execute({ assetId: 7, start: 3, end: 3 }, signal);
    assert.match(JSON.stringify(result), /raw-dxf/);
    assert.deepEqual(trace.at(-1), { id: 1, name: "cad_read_dxf", status: "done", input: { assetId: 7, start: 3, end: 3 }, output: { lineCount: 1 } });
});

test("CAD 工具先报告执行中，记录摘要且区分失败和停止", async () => {
    const controller = new AbortController();
    const signal = controller.signal;
    const trace: CadToolTrace[] = [];
    const { tools } = traceCadTools({ prompt: "绘图", tools: {
        cad_submit_dxf: { description: "提交", inputSchema: z.any(), async execute() {
            assert.equal(trace.at(-1)?.status, "running");
            return { ok: false, error: "超差", result: { differenceMm: 50, lines: [{ text: "raw-dxf" }] } };
        } },
        cad_material_search: { description: "搜索", inputSchema: z.any(), async execute() {
            controller.abort();
            return { ok: true, result: null };
        } },
    } }, signal, event => trace.push(event));
    await tools.cad_submit_dxf.execute({ candidate: { recipe: "raw-recipe" } }, signal);
    await assert.rejects(tools.cad_material_search.execute({ query: "沙发" }, signal));
    assert.deepEqual(trace.map(({ id, status }) => [id, status]), [[1, "running"], [1, "failed"], [2, "running"], [2, "stopped"]]);
    assert.deepEqual(trace[1].output, { error: "超差", differenceMm: 50, lineCount: 1 });
    assert.doesNotMatch(JSON.stringify(trace), /raw-recipe|raw-dxf/);
});
