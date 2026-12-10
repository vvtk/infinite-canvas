import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { toolLabels, traceCadTools, type CadToolTrace } from "../src/agent/tool-trace";

test("CAD 视图工具卡片保留取景参数与截图写入回执", async () => {
    const signal = new AbortController().signal;
    const trace: CadToolTrace[] = [];
    const output = { center: [20, 30], height: 100, viewportPx: [1200, 600], extents: [[0, 0], [100, 50]], space: "Model" };
    const { tools } = traceCadTools({ prompt: "取景并截图", tools: {
        cad_set_view: { description: "调整", inputSchema: z.any(), async execute() { return { ok: true, result: output }; } },
        cad_capture_view: { description: "截图", inputSchema: z.any(), async execute() {
            return { ok: true, result: { name: "局部.png", width: 1200, height: 600, status: "截图已添加到画布并连线" } };
        } },
    } }, signal, event => trace.push(event));
    await tools.cad_set_view.execute({ action: "center", center: [20, 30], height: 100 }, signal);
    await tools.cad_capture_view.execute({ name: "局部" }, signal);
    assert.equal(toolLabels.cad_get_view, "读取 CAD 视图");
    assert.deepEqual(trace[1].input, { action: "center", center: [20, 30], height: 100 });
    assert.deepEqual(trace[1].output, output);
    assert.deepEqual(trace[3].output, { name: "局部.png", width: 1200, height: 600, status: "截图已添加到画布并连线" });
});

test("CAD 联网搜索状态复用工具卡片并原位更新", () => {
    const trace: CadToolTrace[] = [];
    const { onWebSearch } = traceCadTools({ prompt: "查询标准", tools: {} }, new AbortController().signal, event => trace.push(event), true);
    assert.ok(onWebSearch);
    onWebSearch({ query: "绘图标准", status: "running" });
    onWebSearch({ query: "绘图标准", status: "failed" });
    assert.deepEqual(trace, [
        { id: 1, name: "web_search", status: "running", input: { query: "绘图标准" } },
        { id: 1, name: "web_search", status: "failed", input: { query: "绘图标准" }, output: { error: "联网搜索未完成。" } },
    ]);
});

test("素材目录卡片保留完整系列和分类选项", async () => {
    const signal = new AbortController().signal;
    const result = { series: [{ slug: "seating", name: "座椅" }], categories: [{ slug: "residential-furniture", name: "住宅家具" }] };
    const trace: CadToolTrace[] = [];
    const { tools } = traceCadTools({ prompt: "查询目录", tools: {
        cad_material_list_filters: { description: "列出选项", inputSchema: z.object({}), async execute() { return { ok: true, result }; } },
    } }, signal, event => trace.push(event));
    await tools.cad_material_list_filters.execute({}, signal);
    assert.deepEqual(trace.at(-1)?.output, result);
});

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
