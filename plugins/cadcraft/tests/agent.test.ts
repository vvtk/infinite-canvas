import type { MaterialLibrary, ResolvedMaterialPlacement } from "../src/agent/material-library";
import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync } from "fflate";
import { historicalFileAttachments, upstreamAttachments, type CanvasNodeContext, type ReadonlyCanvasNode, type RunTextAgentInput } from "@infinite-canvas/plugin-sdk";
import { runCadTask, type CadCandidate, type CadDelivery, type CadTaskState } from "../src/agent/task";
import type { CadView, CadViewInput } from "../src/editor/view";
import { readCadAttachments, snapshotAttachments } from "../src/agent/attachments";
import { encodeDxf, readDxfText } from "../src/agent/dxf";
import { attachCadSession, delegateCad, registerCadPanel } from "../src/agent/session";

const signal = new AbortController().signal;
const text = ["0", "SECTION", "2", "ENTITIES", "0", "LINE", "8", "0", "10", "0", "20", "0", "11", "100", "21", "0", "0", "ENDSEC", "0", "EOF", ""].join("\n");
const original = { name: "原图.dxf", bytes: encodeDxf(text) };
type Run = (input: RunTextAgentInput) => Promise<{ text: string }>;

function fixture(runAgent: Run, file: typeof original | null = original) {
    const calls: unknown[] = [];
    return {
        calls,
        runAgent,
        async generateDxf(recipe: string, units: number, _signal?: AbortSignal, _source?: typeof original) {
            calls.push(["生成", recipe, units]);
            return { bytes: encodeDxf(text.replace("100", "300")), sizeChecks: [] };
        },
        async snapshot() { return { file, drawing: { entityCount: 1 } }; },
        async deliverDraft(candidate: typeof original, mode: CadDelivery) { calls.push(["交付", mode, candidate]); },
        async prepare(candidate: typeof original): Promise<CadCandidate> {
            calls.push(["试开", candidate.name, readDxfText(candidate.bytes)]);
            return {
                loaded: { space: "Model", counts: { Line: 1, Text: 2 } },
                present() { calls.push(["展示", candidate]); },
                async deliver(mode: CadDelivery) { calls.push(["交付", mode, candidate]); },
                dispose() { calls.push("释放预览"); },
            };
        },
    };
}

const change = { candidate: { kind: "patch", hunks: [{ line: 14, before: "100\n", after: "200\n" }], renameLayer: null, delivery: "draft" } };

test("CAD Agent 调整当前视图并多次截图，失败时返回真实原因", async () => {
    const calls: unknown[] = [];
    const view: CadView = { center: [0, 0], height: 100, twist: 0, viewportPx: [1200, 600], extents: [[0, 0], [100, 50]], space: "Model" };
    const io = fixture(async ({ tools, system }) => {
        assert.match(system ?? "", /cad_get_view[\s\S]*cad_set_view[\s\S]*cad_capture_view/);
        assert.deepEqual(await tools.cad_get_view.execute({}, signal), { ok: true, result: view });
        assert.equal((await tools.cad_set_view.execute({ action: "fit" }, signal)).ok, true);
        assert.equal((await tools.cad_capture_view.execute({ name: "全图" }, signal)).ok, true);
        assert.equal((await tools.cad_set_view.execute({ action: "window", min: [0, 0], max: [50, 50] }, signal)).ok, true);
        assert.equal((await tools.cad_capture_view.execute({}, signal)).ok, true);
        assert.deepEqual(await tools.cad_capture_view.execute({ name: "失败" }, signal), { ok: false, error: "图片写入失败" });
        assert.equal((await tools.cad_set_view.execute({ action: "zoom", factor: 0 }, signal)).ok, false);
        return { text: "已添加全图和局部截图，第三张写入失败。" };
    });
    await runCadTask({ prompt: "适合全图截图，再放大左侧区域截图" }, {
        ...io,
        async getView() { calls.push("读取"); return view; },
        async setView(input: CadViewInput) { calls.push(input); return view; },
        async captureView(name: string) {
            calls.push(name);
            if (name === "失败") throw new Error("图片写入失败");
            return { name, width: 1200, height: 600, status: "截图已添加到画布并连线" };
        },
    }, signal);
    assert.deepEqual(calls, ["读取", { action: "fit" }, "全图", { action: "window", min: [0, 0], max: [50, 50] }, original.name, "失败"]);
    assert.deepEqual(io.calls, [], "只调整视图和截图不能提交或修改 DXF");
});

test("CAD Agent 截取新候选前先呈现新图，取景后仍完成原交付", async () => {
    let presented = false;
    const io = fixture(async ({ tools }) => {
        await tools.cad_inspect.execute({}, signal);
        assert.equal((await tools.cad_submit_dxf.execute(change, signal)).ok, true);
        assert.equal((await tools.cad_set_view.execute({ action: "fit" }, signal)).ok, true);
        assert.equal((await tools.cad_capture_view.execute({}, signal)).ok, true);
        return { text: "已调整图纸并截图。" };
    });
    const prepare = io.prepare;
    const result = await runCadTask({ prompt: "修改并截图到画布" }, {
        ...io,
        async prepare(file) {
            const candidate = await prepare(file);
            return { ...candidate, present(active) {
                assert.equal(presented, false, "同一候选只需提前呈现一次");
                presented = true;
                candidate.present(active);
            } };
        },
        async setView() { assert.ok(presented); return { center: [0, 0], height: 100 } as CadView; },
        async captureView(name) {
            assert.ok(presented, "不能截到旧编辑器");
            return { name, width: 1200, height: 600, status: "截图已添加到画布并连线" };
        },
    }, signal);
    assert.equal(result.status, "draft");
    assert.deepEqual(io.calls.map(call => Array.isArray(call) ? call[0] : call), ["试开", "展示", "交付", "释放预览"]);
});

test("CAD Agent 失效图纸和停止中的取景不再截图，并拒绝并行视图操作", async () => {
    for (const stopped of [false, true]) {
        const owner = new AbortController();
        let current = true;
        const io = fixture(async ({ tools }) => {
            const pending = tools.cad_set_view.execute({ action: "fit" }, signal);
            const capture = await tools.cad_capture_view.execute({}, signal);
            assert.equal(capture.ok, false);
            assert.match(capture.ok ? "" : capture.error, /正在处理图纸/);
            current = false;
            if (stopped) owner.abort(new Error("已停止"));
            finish();
            if (stopped) await assert.rejects(pending, /已停止/);
            else {
                const result = await pending;
                assert.equal(result.ok, false);
                assert.match(result.ok ? "" : result.error, /图纸已切换/);
                assert.equal((await tools.cad_capture_view.execute({}, signal)).ok, false);
            }
            return { text: "图纸已变化，未截图。" };
        });
        let finish!: () => void;
        const wait = new Promise<void>(resolve => { finish = resolve; });
        const result = runCadTask({ prompt: "截图" }, {
            ...io,
            assertCurrent(active) { active.throwIfAborted(); if (!current) throw new Error("图纸已切换"); },
            async setView() { await wait; return {} as CadView; },
            async captureView() { assert.fail("失效取景不应写入图片"); },
        }, owner.signal);
        if (stopped) await assert.rejects(result, /已停止/);
        else await result;
    }
});

for (const mode of ["draft", "saved", "downloaded"] as const) {
    test(`CAD Agent 直接用完整说明，以 ezdxf 生成并校验后交付 ${mode}`, async () => {
        const recipe = JSON.stringify([
            { target: "layers", method: "new", args: ["WALL"] },
            { target: "modelspace", method: "add_arc", args: [[0, 0], 100, 0, 90], kwargs: { dxfattribs: { layer: "WALL" } } },
            { target: "modelspace", method: "add_text", args: ["测试"], kwargs: { height: 10 } },
        ]);
        const io = fixture(async ({ system, tools }) => {
            await tools.cad_inspect.execute({}, signal);
            assert.match(system ?? "", /配方与单位[\s\S]*几何[\s\S]*文本与标注[\s\S]*图层[\s\S]*图块与布局/);
            assert.match(system ?? "", /add_lwpolyline[\s\S]*add_arc[\s\S]*add_text[\s\S]*add_blockref/);
            assert.ok(!tools.cad_ezdxf_docs);
            const candidate = { kind: "new", name: "新图", units: "mm", recipe, delivery: mode };
            assert.equal(tools.cad_submit_dxf.inputSchema.safeParse({ candidate: { ...candidate, delivery: "invalid" } }).success, false);
            const result = await tools.cad_submit_dxf.execute({ candidate }, signal);
            assert.equal(result.ok, true);
            assert.ok(result.ok && result.result && typeof result.result === "object" && "loaded" in result.result);
            assert.deepEqual(result.result.loaded, { space: "Model", counts: { Line: 1, Text: 2 } });
            assert.equal(io.calls.length, 2);
            return { text: "已生成图纸" };
        });
        const result = await runCadTask({ prompt: "新建图纸" }, io, signal);
        assert.equal(result.status, mode);
        assert.match(result.summary, /单行文字 2 个，多行文字 0 个。字形显示需在画布中核对。/);
        const file = { name: "新图.dxf", bytes: encodeDxf(text.replace("100", "300")) };
        assert.deepEqual(io.calls, [["生成", recipe, 4], ["试开", file.name, readDxfText(file.bytes)], ["交付", mode, file], "释放预览"]);
    });
}

test("修复后的补丁仍按固定输入提交，校验成功后打开草稿", async () => {
    const io = fixture(async ({ tools }) => {
        await tools.cad_inspect.execute({}, signal);
        const broken = { candidate: { ...change.candidate, hunks: [{ line: 20, before: "EOF\n", after: "BROKEN\n" }] } };
        assert.equal((await tools.cad_submit_dxf.execute(broken, signal)).ok, false);
        const read = await tools.cad_read_dxf.execute({ start: 14, end: 14 }, signal);
        assert.deepEqual(read, { ok: true, result: { lines: [{ line: 14, text: "100", ending: "\n" }] } });
        assert.equal((await tools.cad_submit_dxf.execute(change, signal)).ok, true);
        return { text: "已调整尺寸" };
    });
    const result = await runCadTask({ prompt: "修改当前图纸" }, io, signal);
    assert.equal(result.status, "draft");
    assert.equal(readDxfText(original.bytes), text);
    assert.deepEqual(io.calls[0], ["试开", original.name, text.replace("100", "200")]);
});

test("按关键词定位原始行，保留 Windows DXF 的空格和 CRLF", async () => {
    const file = { ...original, bytes: encodeDxf(text.replace("100", " 100").replaceAll("\n", "\r\n")) };
    const io = fixture(async ({ tools }) => {
        await tools.cad_inspect.execute({}, signal);
        const read = await tools.cad_read_dxf.execute({ match: "100" }, signal);
        assert.deepEqual(read, { ok: true, result: { lines: [{ line: 14, text: " 100", ending: "\r\n" }] } });
        const result = await tools.cad_submit_dxf.execute({ candidate: {
            ...change.candidate,
            hunks: [{ line: 14, before: " 100", after: " 200" }],
        } }, signal);
        assert.equal(result.ok, true);
        return { text: "已调整尺寸" };
    }, file);
    await runCadTask({ prompt: "修改当前图纸" }, io, signal);
    assert.deepEqual(io.calls[0], ["试开", file.name, readDxfText(file.bytes)?.replace("100", "200")]);
});

test("并行提交或成功后的提交不会替换已进入试开的候选", async () => {
    const io = fixture(async ({ tools }) => {
        await tools.cad_inspect.execute({}, signal);
        const second = { candidate: { ...change.candidate, delivery: "saved" } };
        const first = tools.cad_submit_dxf.execute(change, signal);
        assert.equal((await tools.cad_submit_dxf.execute(second, signal)).ok, false);
        assert.equal((await first).ok, true);
        assert.equal((await tools.cad_submit_dxf.execute(second, signal)).ok, false);
        return { text: "" };
    });
    assert.equal((await runCadTask({ prompt: "修改当前图纸" }, io, signal)).status, "draft");
    assert.deepEqual(io.calls.map((call) => Array.isArray(call) ? call[0] : call), ["试开", "交付", "释放预览"]);
});

test("重复的试开失败结束本轮，禁止交付", async () => {
    const io = fixture(async ({ tools }) => {
        await tools.cad_inspect.execute({}, signal);
        assert.equal((await tools.cad_submit_dxf.execute(change, signal)).ok, false);
        const result = await tools.cad_submit_dxf.execute(change, signal);
        assert.deepEqual(result, { ok: false, error: "试开失败", stop: true });
        return { text: "模型声称已完成" };
    });
    io.prepare = async () => { throw new Error("试开失败"); };
    await assert.rejects(runCadTask({ prompt: "修改图纸" }, io, signal), /试开失败/);
    assert.deepEqual(io.calls, []);
});

test("验证后取消任务或切换画布，候选预览被释放且不会交付", async () => {
    for (const reason of ["用户停止", "切换画布"]) {
        const controller = new AbortController();
        const io = fixture(async ({ tools }) => {
            await tools.cad_inspect.execute({}, signal);
            assert.equal((await tools.cad_submit_dxf.execute(change, signal)).ok, true);
            controller.abort(new Error(reason));
            return { text: "" };
        });
        await assert.rejects(runCadTask({ prompt: "修改图纸" }, io, controller.signal), { message: reason });
        assert.deepEqual(io.calls, [["试开", original.name, text.replace("100", "200")], "释放预览"]);
    }
});

test("默认保存验收后的 DXF，写入失败后用同一份成果重试", async () => {
    const io = fixture(async ({ tools }) => {
        await tools.cad_inspect.execute({}, signal);
        const { delivery: _delivery, ...candidate } = change.candidate;
        assert.equal((await tools.cad_submit_dxf.execute({ candidate }, signal)).ok, true);
        return { text: "已修改图纸" };
    });
    const prepare = io.prepare;
    io.prepare = async file => {
        assert.equal(readDxfText(file.bytes), text.replace("100", "200"));
        const candidate = await prepare(file);
        return { ...candidate, async deliver(mode) {
            assert.equal(mode, "saved");
            throw new Error("节点写入失败");
        } };
    };
    const state: CadTaskState = { completed: 0 };
    const failed = await runCadTask({ prompt: "修改图纸" }, io, signal, state);
    assert.equal(failed.status, "answered");
    assert.match(failed.summary, /节点写入失败/);
    const verifiedFile = state.pendingSave?.file;
    assert.ok(verifiedFile);
    io.runAgent = async () => assert.fail("重试保存不应调用模型");
    io.prepare = async file => { assert.equal(file, verifiedFile); return prepare(file); };
    assert.equal((await runCadTask({ prompt: "重试保存" }, io, signal, state)).status, "saved");
    assert.equal(state.pendingSave, undefined);
});

test("二进制 DXF 可读摘要，只读答复不创建候选文件", async () => {
    const io = fixture(async ({ tools }) => {
        const info = await tools.cad_inspect.execute({}, signal);
        assert.deepEqual(info, { ok: true, result: { drawing: { entityCount: 1 }, name: original.name, patchable: false, lineCount: 0, revision: 0 } });
        assert.equal((await tools.cad_read_dxf.execute({ start: 1, end: 1 }, signal)).ok, false);
        return { text: "有一个实体" };
    }, { name: original.name, bytes: Uint8Array.of(0).buffer });
    assert.deepEqual(await runCadTask({ prompt: "查看图纸" }, io, signal), { status: "answered", summary: "有一个实体" });
    assert.deepEqual(io.calls, []);
});

test("画布委派仅唤起相同项目的 CAD 节点并等待结果", async () => {
    const owner = new AbortController();
    const scope = { kind: "project", projectId: "project-1", signal: owner.signal } as const;
    const other = attachCadSession({ node: { id: "cad-a" }, scope: { ...scope, projectId: "project-2" } } as CanvasNodeContext,
        async () => { throw new Error("不应调用其他画布"); });
    let release: (() => void) | undefined;
    const unregister = registerCadPanel(async (nodeId, binding) => {
        assert.equal(nodeId, "cad-a");
        assert.equal(binding.projectId, "project-1");
        release = attachCadSession({ node: { id: nodeId }, scope } as CanvasNodeContext, async prompt => ({ status: "answered", summary: prompt }));
    });
    try {
        assert.deepEqual(await delegateCad("cad-a", "读取图纸", scope, owner.signal), { status: "answered", summary: "读取图纸" });
    } finally { other(); release?.(); unregister(); owner.abort(); }
});

test("打开图纸期间取消委派可清除等待，并允许重新委派", async () => {
    const project = new AbortController();
    const caller = new AbortController();
    const scope = { kind: "project", projectId: "project-cancel", signal: project.signal } as const;
    let launches = 0;
    let release: (() => void) | undefined;
    const unregister = registerCadPanel(async nodeId => {
        if (++launches === 2) {
            release = attachCadSession({ node: { id: nodeId }, scope } as CanvasNodeContext,
                async prompt => ({ status: "answered", summary: prompt }));
        }
    });
    try {
        const pending = delegateCad("cad-a", "首次委派", scope, caller.signal);
        caller.abort(new Error("已停止委派"));
        await assert.rejects(pending, /已停止委派/);
        assert.equal((await delegateCad("cad-a", "重新委派", scope, project.signal)).summary, "重新委派");
    } finally { release?.(); unregister(); project.abort(); }
});


test("CAD Agent 按行完整读取已下载素材，素材与当前草稿各自独立", async () => {
    const first = "  0\r\nSECTION\n  2\rENTITIES\n  0\nENDSEC\n  0\nEOF";
    const second = first.replace("ENTITIES", "BLOCKS");
    const materialLibrary = {
        async getDxf(id: number) {
            return { summary: { dxf: { lineCount: 8 } }, source: id === 1 ? first : second };
        },
    } as unknown as MaterialLibrary;
    await runCadTask({ prompt: "读取两个素材" }, {
        ...fixture(async ({ tools }) => {
            const read = (input: unknown) => tools.cad_read_dxf.execute(input, signal);
            assert.match(JSON.stringify(await read({ assetId: 1, start: 1, end: 1 })), /尚未下载.*cad_material_get_dxf/);
            const downloaded = await tools.cad_material_get_dxf.execute({ id: 1 }, signal);
            assert.ok(downloaded.ok);
            assert.deepEqual(downloaded.result, { dxf: { lineCount: 8 }, readWith: { tool: "cad_read_dxf", assetId: 1 } });
            const parts = [await read({ assetId: 1, start: 1, end: 4 }), await read({ assetId: 1, start: 5, end: 8 })];
            const reconstructed = parts.flatMap(part => {
                assert.ok(part.ok);
                const { lines } = part.result as { lines: { text: string; ending: string }[] };
                return lines.map(({ text, ending }) => text + ending);
            }).join("");
            assert.equal(reconstructed, first);
            assert.equal((await read({ assetId: 1, start: 1, end: 9 })).ok, false);
            await tools.cad_material_get_dxf.execute({ id: 2 }, signal);
            const match = await read({ assetId: 2, match: "BLOCKS" });
            assert.ok(match.ok);
            assert.deepEqual(match.result, { lines: [{ line: 4, text: "BLOCKS", ending: "\n" }] });
            await tools.cad_inspect.execute({}, signal);
            const current = await read({ match: "100" });
            assert.ok(current.ok);
            assert.deepEqual(current.result, { lines: [{ line: 14, text: "100", ending: "\n" }] });
            return { text: "已读取" };
        }),
        materialLibrary,
    }, signal);
});

test("CAD Agent 改词重查，候选只能放置任务已下载的素材", async () => {
    const queries: string[] = [];
    let downloads = 0;
    const item = { id: 297, name: "Office Desk with Chair", blockName: "DESK-CHAIR", sourceUnits: "inch" };
    const materialLibrary = {
        async search(input: { query?: string }) {
            queries.push(input.query!);
            const items = queries.length === 1 ? [] : [item];
            return { catalog: {}, search: { total: items.length, mode: "semantic", retrieval: "hybrid_rrf" }, items };
        },
        async getDxf(id: number) {
            if (id === 298) throw new Error("素材下载失败");
            downloads++;
            return { summary: { asset: item, dxf: { placeable: true } }, source: text };
        },
    } as unknown as MaterialLibrary;
    const candidate = { kind: "new", name: "复用桌椅", units: "mm", placements: [{ assetId: 297, insert: [100, 200], rotation: 90, targetWidth: 2400 }], delivery: "draft" };
    const io = {
        ...fixture(async ({ system, tools }) => {
            assert.match(system, /不匹配时改词再查/);
            await tools.cad_inspect.execute({}, signal);
            assert.equal((await tools.cad_material_search.execute({ query: "办公桌椅" }, signal)).ok, true);
            assert.equal((await tools.cad_material_search.execute({ query: "office desk chair plan" }, signal)).ok, true);
            assert.match(JSON.stringify(await tools.cad_submit_dxf.execute({ candidate }, signal)), /尚未下载/);
            assert.equal((await tools.cad_material_get_dxf.execute({ id: 298 }, signal)).ok, false);
            const material = await tools.cad_material_get_dxf.execute({ id: 297 }, signal);
            assert.equal(material.ok, true);
            assert.doesNotMatch(JSON.stringify(material), /ENDSEC/);
            assert.equal((await tools.cad_material_get_dxf.execute({ id: 297 }, signal)).ok, true);
            assert.equal(tools.cad_submit_dxf.inputSchema.safeParse({ candidate: { ...candidate, placements: [{ ...candidate.placements[0], targetWidth: 0 }] } }).success, false);
            const recipe = JSON.stringify([{ target: "modelspace", method: "add_line", args: [[0, 0], [1, 1]] }]);
            assert.match(JSON.stringify(await tools.cad_submit_dxf.execute({ candidate: { ...candidate, recipe, templateAssetIds: [298] } }, signal)), /模板素材.*尚未下载/);
            assert.match(JSON.stringify(await tools.cad_submit_dxf.execute({ candidate: { ...candidate, templateAssetIds: [297] } }, signal)), /须提供绘图配方/);
            const result = await tools.cad_submit_dxf.execute({ candidate: { ...candidate, recipe, templateAssetIds: [297] } }, signal);
            assert.equal(result.ok, true);
            assert.match(JSON.stringify(result), /Office Desk with Chair/);
            assert.ok(result.ok);
            assert.match(JSON.stringify(result.result), /参考模板重绘/);
            assert.match(JSON.stringify(result.result), /尺寸校核通过/);
            return { text: "已放置调整尺寸的图块，并参考模板重绘" };
        }),
        materialLibrary,
        async generateDxf(recipe: string, units: number, _signal: AbortSignal, source?: typeof original, placements?: ResolvedMaterialPlacement[]) {
            assert.match(recipe, /add_line/);
            assert.equal(units, 4);
            assert.equal(source, undefined);
            assert.deepEqual(placements, [{ ...candidate.placements[0], blockName: item.blockName, name: item.name, source: text }]);
            return { bytes: encodeDxf(text.replace("100", "300")), sizeChecks: [{ index: 0, originalSize: [2000, 1000] as [number, number], actualSize: [2400, 1200] as [number, number], targetSize: [2400, 1200] as [number, number], mmPerUnit: 1 }] };
        },
    };
    const result = await runCadTask({ prompt: "用素材绘制办公桌椅" }, io, signal);
    assert.equal(result.status, "draft");
    assert.deepEqual(queries, ["办公桌椅", "office desk chair plan"]);
    assert.equal(downloads, 1);
});

const plan = {
    steps: ["outline", "detail", "annotation"].map(id => ({
        id, title: id, goal: id, checks: [{ kind: "entities", type: "LINE", minimum: 1 }],
    })),
    delivery: "saved",
};

const stepPatch = (stepId: string, baseRevision: number, before: string, after: string) => ({
    stepId, baseRevision, candidate: { ...change.candidate, hunks: [{ line: 14, before, after }] },
});

test("分步新建校验失败不推进版本，追加和补丁接续当前草稿，只交付最终文件", async () => {
    const state: CadTaskState = { completed: 0 };
    const io = fixture(async ({ tools }) => {
        await tools.cad_inspect.execute({}, signal);
        assert.equal((await tools.cad_plan.execute(plan, signal)).ok, true);
        assert.equal((await tools.cad_finish_plan.execute({ revision: 0 }, signal)).ok, false);
        assert.equal((await tools.cad_submit_dxf.execute(stepPatch("detail", 0, "100", "200"), signal)).ok, false);
        assert.equal((await tools.cad_submit_dxf.execute({
            stepId: "outline", baseRevision: 0,
            candidate: { kind: "new", name: "样图", units: "mm", recipe: "[]", delivery: "draft" },
        }, signal)).ok, true);
        assert.equal(state.completed, 1);
        assert.deepEqual(io.calls.filter(call => Array.isArray(call) && call[0] === "展示"), [["展示", state.file]]);
        const append = { stepId: "detail", baseRevision: 1, candidate: { kind: "append", recipe: "detail" } };
        const first = tools.cad_submit_dxf.execute(append, signal);
        assert.equal((await tools.cad_submit_dxf.execute(append, signal)).ok, false);
        assert.equal((await first).ok, true);
        assert.equal((await tools.cad_read_dxf.execute({ revision: 1, match: "400" }, signal)).ok, false);
        assert.match(JSON.stringify(await tools.cad_read_dxf.execute({ revision: 2, match: "400" }, signal)), /400/);
        assert.equal((await tools.cad_submit_dxf.execute(stepPatch("annotation", 2, "300", "500"), signal)).ok, false);
        assert.equal(state.completed, 2);
        assert.equal(io.calls.filter(call => Array.isArray(call) && call[0] === "展示").length, 2);
        assert.equal((await tools.cad_submit_dxf.execute(stepPatch("annotation", 2, "400", "500"), signal)).ok, true);
        assert.equal((await tools.cad_finish_plan.execute({ revision: 3 }, signal)).ok, true);
        assert.equal(io.calls.filter(call => Array.isArray(call) && call[0] === "交付").length, 0);
        return { text: "三步完成" };
    }, null);
    io.generateDxf = async (_recipe, units, _signal, source) => {
        if (!source) {
            assert.equal(units, 4);
            return { bytes: encodeDxf(text.replace("100", "300")), sizeChecks: [] };
        }
        assert.equal(readDxfText(source.bytes), text.replace("100", "300"));
        return { bytes: encodeDxf(text.replace("100", "400")), sizeChecks: [] };
    };
    const result = await runCadTask({ prompt: "生成三个成果" }, io, signal, state);
    assert.equal(result.status, "saved");
    assert.equal(io.calls.filter(call => Array.isArray(call) && call[0] === "试开").length, 3);
    assert.deepEqual(io.calls.filter(call => Array.isArray(call) && call[0] === "交付"), [["交付", "saved", { name: "样图.dxf", bytes: encodeDxf(text.replace("100", "500")) }]]);
});

test("已有图停止后从最新草稿续做，保存失败后只重试交付", async () => {
    const state: CadTaskState = { completed: 0 };
    const controller = new AbortController();
    const io = fixture(async ({ tools }) => {
        await tools.cad_inspect.execute({}, signal);
        await tools.cad_plan.execute(plan, signal);
        assert.equal((await tools.cad_submit_dxf.execute(stepPatch("outline", 0, "100", "200"), signal)).ok, true);
        controller.abort(new Error("用户停止"));
        return { text: "" };
    });
    await assert.rejects(runCadTask({ prompt: "分三步改图" }, io, controller.signal, state), /用户停止/);
    assert.equal(state.completed, 1);
    await assert.rejects(runCadTask({ prompt: "继续" }, { ...io, assertCurrent() { throw new Error("当前图纸已变化"); } }, signal, state), /当前图纸已变化/);
    io.runAgent = async ({ tools }) => {
        assert.match(JSON.stringify(await tools.cad_inspect.execute({}, signal)), /"revision":1/);
        assert.equal((await tools.cad_submit_dxf.execute(stepPatch("detail", 1, "200", "300"), signal)).ok, true);
        assert.equal((await tools.cad_submit_dxf.execute(stepPatch("annotation", 2, "300", "400"), signal)).ok, true);
        assert.equal((await tools.cad_finish_plan.execute({ revision: 3 }, signal)).ok, true);
        return { text: "已绘制" };
    };
    const deliverDraft = io.deliverDraft;
    io.deliverDraft = async () => { throw new Error("节点写入失败"); };
    const paused = await runCadTask({ prompt: "继续" }, io, signal, state);
    assert.equal(paused.status, "answered");
    assert.match(paused.summary, /节点写入失败.*重试交付/);
    io.runAgent = async () => { assert.fail("重试保存不应调用模型"); };
    io.prepare = async () => assert.fail("重试保存应复用已显示的草稿");
    io.deliverDraft = deliverDraft;
    assert.equal((await runCadTask({ prompt: "重试交付" }, io, signal, state)).status, "saved");
});

test("跨图实测失败后修正，后续不能通过改源平面绕过已通过的校核", async () => {
    const state: CadTaskState = { completed: 0 };
    const crossPlan = {
        steps: [
            { id: "outline", title: "补立面", goal: "核对门洞", checks: [{
                kind: "elevationOpening", object: "入口门", planAxes: [{ handle: "A" }, { handle: "B" }],
                viewAxes: [{ handle: "E" }, { handle: "F" }], planEdges: [{ handle: "C" }, { handle: "D" }],
                viewEdges: [{ layer: "DOOR_L" }, { layer: "DOOR_R" }],
            }] },
            plan.steps[2],
        ], delivery: "draft",
    };
    const io = {
        ...fixture(async ({ tools }) => {
            await tools.cad_inspect.execute({}, signal);
            assert.equal((await tools.cad_read_geometry.execute({ revision: 0, handles: ["A"] }, signal)).ok, true);
            assert.equal((await tools.cad_plan.execute(crossPlan, signal)).ok, true);
            const failed = await tools.cad_submit_dxf.execute(stepPatch("outline", 0, "100", "850"), signal);
            assert.ok(!failed.ok);
            assert.match(failed.error, /预期 900 mm，实测 850 mm，差 50 mm/);
            assert.match(JSON.stringify(failed.result), /"differenceMm":50/);
            assert.equal(state.completed, 0);
            assert.equal((await tools.cad_submit_dxf.execute(stepPatch("outline", 0, "100", "900"), signal)).ok, true);
            const changedSource = await tools.cad_submit_dxf.execute(stepPatch("annotation", 1, "900", "901"), signal);
            assert.ok(!changedSource.ok);
            assert.match(changedSource.error, /已锁定的源图/);
            assert.equal(state.completed, 1);
            assert.equal((await tools.cad_submit_dxf.execute(stepPatch("annotation", 1, "900", "902"), signal)).ok, true);
            assert.equal((await tools.cad_finish_plan.execute({ revision: 2 }, signal)).ok, true);
            return { text: "立面与标注完成" };
        }),
        async readGeometry(source: string, refs: import("../src/agent/geometry").EntityRef[]) {
            const line = (handle: string, x: number, layer = "0"): import("../src/agent/geometry").GeometryEntity => ({
                handle, layer, type: "LINE", points: [[x, 0, 0], [x, 3000, 0]],
            });
            const entities = [line("A", 0), line("B", 6000), line("C", 1000), line("D", source.includes("901") ? 1901 : 1900),
                line("E", 10000), line("F", 16000), line("10", 11000, "DOOR_L"), line("11", source.includes("850") ? 11850 : 11900, "DOOR_R")];
            return { mmPerUnit: 1, entities: entities.filter(entity => refs.some(ref => ref.handle === entity.handle || ref.layer === entity.layer)) };
        },
    };
    const result = await runCadTask({ prompt: "补立面并校核门洞" }, io, signal, state);
    assert.equal(result.status, "draft");
    assert.match(result.summary, /已实测几何：入口门/);
});

function triangleGlb(uri?: string, horizontal = false, named = true) {
    const positions = horizontal ? [0, 0, 0, 2, 0, 0, 0, 0, -3] : [0, 0, 0, 2, 0, 0, 0, 3, 0];
    return glb({
        asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }],
        nodes: [{ name: named ? "建筑 墙板" : undefined, mesh: 0, translation: [10, 2, 5] }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: horizontal ? [0, 0, -3] : [0, 0, 0], max: horizontal ? [2, 0, 0] : [2, 3, 0] }],
        buffers: [{ byteLength: 36, uri }], bufferViews: [{ buffer: 0, byteLength: 36 }],
    }, positions);
}

function glb(scene: object, positions: number[]) {
    const json = Buffer.from(JSON.stringify(scene));
    const jsonLength = Math.ceil(json.byteLength / 4) * 4;
    const geometryBytes = positions.length * 4;
    const bytes = new ArrayBuffer(28 + jsonLength + geometryBytes);
    const view = new DataView(bytes);
    for (const [index, value] of [0x46546c67, 2, bytes.byteLength, jsonLength, 0x4e4f534a].entries()) view.setUint32(index * 4, value, true);
    const jsonChunk = new Uint8Array(bytes, 20, jsonLength);
    jsonChunk.fill(32);
    jsonChunk.set(json);
    view.setUint32(20 + jsonLength, geometryBytes, true);
    view.setUint32(24 + jsonLength, 0x004e4942, true);
    positions.forEach((value, index) => view.setFloat32(28 + jsonLength + index * 4, value, true));
    return bytes;
}

test("CAD Agent 从附件 ID 读取上游 GLB 和历史 DXF，并区分失效、格式错误与取消", async () => {
    const model = { id: "model", type: "sketchup-viewer:model", title: "建筑预览", metadata: {
        mediaKind: "image", storageKey: "preview", sketchupView: { slot: "source", name: "原建筑.glb" },
        attachments: [{ slot: "source", storageKey: "building" }],
    } } as ReadonlyCanvasNode;
    const sent = snapshotAttachments("latest", upstreamAttachments([model]));
    const prior = historicalFileAttachments([{ attachments: [
        { id: "old-dxf", name: "上游平面.dxf", mimeType: "application/dxf", storageKey: "drawing", source: "upstream" },
        { id: "lost", name: "失效.glb", mimeType: "model/gltf-binary", storageKey: "lost", source: "upstream" },
        { id: "invalid", name: "截断.glb", mimeType: "model/gltf-binary", storageKey: "invalid", source: "upstream" },
        { id: "external", name: "外部模型.glb", mimeType: "model/gltf-binary", storageKey: "external", source: "upstream" },
        { id: "binary", name: "二进制.dxf", mimeType: "application/dxf", storageKey: "binary", source: "upstream" },
    ] }], sent);
    const blobs = new Map([
        ["building", new Blob([triangleGlb()])], ["drawing", new Blob([original.bytes])],
        ["invalid", new Blob(["glTF"])], ["external", new Blob([triangleGlb("external.bin")])],
        ["binary", new Blob([Uint8Array.of(0)])],
    ]);
    const readAttachment = readCadAttachments([...prior, ...sent], async key => {
        assert.notEqual(key, "preview");
        const blob = key && blobs.get(key);
        if (!blob) throw new Error("源文件已删除");
        return blob;
    });
    const io = fixture(async ({ tools }) => {
        assert.deepEqual(await tools.cad_inspect_model.execute({ attachmentId: sent[0].id }, signal), { ok: true, result: {
            name: "原建筑.glb", unit: "m", dimensions: [2, 3, 0], bounds: { min: [10, 2, 5], max: [12, 5, 5] },
            meshes: 1, triangles: 1, lineSegments: 0,
        } });
        assert.deepEqual(await tools.cad_list_model_parts.execute({ attachmentId: sent[0].id, match: "墙" }, signal), { ok: true, result: {
            name: "原建筑.glb", parts: ["建筑 墙板"],
        } });
        assert.deepEqual(await tools.cad_list_model_parts.execute({ attachmentId: sent[0].id, match: "不存在" }, signal), { ok: true, result: {
            name: "原建筑.glb", parts: [],
        } });
        assert.deepEqual(await tools.cad_read_dxf.execute({ attachmentId: "old-dxf", match: "100" }, signal), { ok: true, result: {
            name: "上游平面.dxf", encoding: "UTF-8", lines: [{ line: 14, text: "100", ending: "\n" }],
        } });
        assert.deepEqual(await tools.cad_read_dxf.execute({ attachmentId: "old-dxf", start: 1, end: 2 }, signal), { ok: true, result: {
            name: "上游平面.dxf", encoding: "UTF-8", lines: [{ line: 1, text: "0", ending: "\n" }, { line: 2, text: "SECTION", ending: "\n" }],
        } });
        assert.equal((await tools.cad_read_dxf.execute({ attachmentId: "old-dxf", start: 1, end: 2, revision: 0 }, signal)).ok, false);
        for (const [id, reason] of [["lost", /失效\.glb.*源文件已删除/], ["invalid", /截断\.glb.*内容不完整/], ["external", /外部模型\.glb.*外部资源/]] as const) {
            const result = await tools.cad_inspect_model.execute({ attachmentId: id }, signal);
            assert.equal(result.ok, false);
            if (!result.ok) assert.match(result.error ?? "", reason);
        }
        const invalidDxf = await tools.cad_read_dxf.execute({ attachmentId: "binary", start: 1, end: 1 }, signal);
        assert.equal(invalidDxf.ok, false);
        if (!invalidDxf.ok) assert.match(invalidDxf.error ?? "", /二进制\.dxf.*NUL/);
        await assert.rejects(tools.cad_inspect_model.execute({ attachmentId: sent[0].id }, AbortSignal.abort(new Error("已取消"))), /已取消/);
        return { text: "已读取建筑和历史图纸。" };
    });
    assert.equal((await runCadTask({ prompt: "读取上游 GLB 的尺寸和部件" }, { ...io, readAttachment }, signal)).status, "answered");
});

test("CAD Agent 将 GLB 世界坐标正投影成毫米 DXF，并通过候选交付", async () => {
    const segments = [
        [[10000, 2000], [12000, 2000]],
        [[12000, 2000], [10000, 5000]],
        [[10000, 5000], [10000, 2000]],
    ];
    const dxf = ["0", "SECTION", "2", "ENTITIES", ...segments.flatMap(([a, b]) => [
        "0", "LINE", "8", "GLB_FRONT", "10", a[0], "20", a[1], "11", b[0], "21", b[1],
    ]), "0", "ENDSEC", "0", "EOF", ""].join("\n");
    const requested = { candidate: { kind: "project_glb", attachmentId: "sent:1", name: "前立面.dxf", view: "front", delivery: "draft" } };
    const io = fixture(async ({ tools }) => {
        await tools.cad_inspect.execute({}, signal);
        assert.equal(tools.cad_submit_dxf.inputSchema.safeParse({ candidate: { ...requested.candidate, view: "perspective" } }).success, false);
        const result = await tools.cad_submit_dxf.execute(requested, signal);
        assert.ok(result.ok);
        assert.deepEqual((result.result as { projection: unknown }).projection, {
            source: "原建筑.glb", view: "front", mode: "new", layer: "GLB_FRONT", unit: "mm", lineSegments: 3, hiddenLines: "included",
        });
        return { text: "已生成前立面。" };
    }, null);
    const result = await runCadTask({ prompt: "把原建筑按前视图转为 DXF" }, {
        ...io,
        readAttachment: async (id, format) => {
            assert.equal(id, "sent:1");
            assert.equal(format, "glb");
            return { name: "原建筑.glb", bytes: triangleGlb() };
        },
        async generateDxf(recipe, units) {
            const canonical = (value: number[][]) => value.map(point => point.join(",")).sort().join("/");
            const steps = JSON.parse(recipe);
            assert.equal(steps.length, 1);
            const [step] = steps;
            assert.equal(step.target, "modelspace");
            assert.equal(step.method, "add_projected_view");
            const [layer, projected] = step.args as [string, number[][][]];
            assert.equal(layer, "GLB_FRONT");
            assert.deepEqual(projected.map(canonical).sort(), segments.map(canonical).sort());
            assert.equal(units, 4);
            return { bytes: encodeDxf(dxf), sizeChecks: [] };
        },
    }, signal);
    assert.equal(result.status, "draft");
    assert.match(result.summary, /3 条线段写入图层 GLB_FRONT，包含遮挡线/);
    assert.deepEqual(io.calls, [["试开", "前立面.dxf", dxf], ["交付", "draft", { name: "前立面.dxf", bytes: encodeDxf(dxf) }], "释放预览"]);
});

test("CAD Agent 在已验收的正视图上停止后复用左视投影产物，追加并复验已有图纸", async () => {
    const front = { name: "立面.dxf", bytes: encodeDxf(text.replace("\n8\n0\n", "\n8\nGLB_FRONT\n")) };
    const combined = readDxfText(front.bytes)!.replace("0\nENDSEC", "0\nLINE\n8\nGLB_LEFT\n10\n400\n20\n2000\n11\n400\n21\n5000\n0\nENDSEC");
    const state: CadTaskState = { completed: 1, file: front, plan: {
        steps: ["front", "left"].map(id => ({ id, title: id, goal: id, checks: [{
            kind: "entities", type: "LINE", layer: `GLB_${id.toUpperCase()}`, minimum: 1,
        }] })),
        delivery: "draft",
    } };
    const append = { stepId: "left", baseRevision: 1, candidate: {
        kind: "project_glb", attachmentId: "sent:1", view: "left", mode: "append", delivery: "draft", parts: ["建筑 墙板"],
    } };
    const controller = new AbortController();
    let projectionId = "";
    let reads = 0;
    const readAttachment = readCadAttachments([{
        id: "sent:1", name: "建筑.glb", mimeType: "model/gltf-binary", storageKey: "history-model", source: "upstream",
    }], async key => {
        assert.equal(key, "history-model");
        reads++;
        return new Blob([triangleGlb()]);
    });
    const first = fixture(async ({ tools }) => {
        const { attachmentId, view, parts } = append.candidate;
        const extracted = await tools.cad_extract_model_edges.execute({ attachmentId, parts }, signal);
        assert.ok(extracted.ok, extracted.error);
        const { edgeSetId } = extracted.result as { edgeSetId: string };
        const projected = await tools.cad_project_model_edges.execute({ edgeSetId, view }, signal);
        assert.ok(projected.ok, projected.error);
        projectionId = (projected.result as { projectionId: string }).projectionId;
        controller.abort(new Error("用户停止试投影"));
        return { text: "" };
    });
    await assert.rejects(runCadTask({ prompt: "试算左视图" }, { ...first, readAttachment }, controller.signal, state), /用户停止试投影/);
    assert.ok(projectionId);
    assert.equal(state.completed, 1);
    assert.equal(state.file, front);
    assert.deepEqual(first.calls, []);
    assert.equal(reads, 1);
    const io = fixture(async ({ tools }) => {
        const inspected = await tools.cad_inspect.execute({}, signal);
        assert.match(JSON.stringify(inspected), new RegExp(projectionId));
        const { edgeSets } = inspected.result as { edgeSets: { edgeSetId: string }[] };
        const top = await tools.cad_project_model_edges.execute({ edgeSetId: edgeSets[0].edgeSetId, view: "top" }, signal);
        assert.ok(top.ok, top.error);
        assert.equal(reads, 1);
        const stale = await tools.cad_submit_dxf.execute({ ...append, baseRevision: 0 }, signal);
        assert.match(stale.error ?? "", /revision 为 1/);
        const missing = await tools.cad_submit_dxf.execute({ ...append, candidate: { ...append.candidate, parts: ["不存在的楼层"] } }, signal);
        assert.match(missing.error ?? "", /建筑\.glb.*找不到.*不存在的楼层/);
        assert.equal(state.completed, 1);
        assert.equal(state.file, front);
        assert.deepEqual(io.calls, []);
        assert.equal(reads, 2);
        const result = await tools.cad_submit_dxf.execute({ ...append, candidate: {
            kind: "project_glb", projectionId, mode: "append", delivery: "draft",
        } }, signal);
        assert.equal(reads, 2);
        assert.ok(result.ok, result.error);
        assert.deepEqual((result.result as { projection: unknown }).projection, {
            source: "建筑.glb", view: "left", mode: "append", layer: "GLB_LEFT", parts: ["建筑 墙板"],
            projectionId, unit: "drawing", lineSegments: 1, hiddenLines: "included",
        });
        assert.equal(state.completed, 2);
        assert.equal((await tools.cad_finish_plan.execute({ revision: 2 }, signal)).ok, true);
        return { text: "已追加左视图。" };
    }, null);
    const result = await runCadTask({ prompt: "继续在同一张 DXF 上追加左视图" }, {
        ...io,
        readAttachment,
        async generateDxf(recipe, _units, _signal, source) {
            assert.equal(source, front);
            const [{ method, args: [layer, [segment]] }] = JSON.parse(recipe);
            assert.equal(method, "add_projected_view");
            assert.equal(layer, "GLB_LEFT");
            assert.deepEqual(segment.sort((a: number[], b: number[]) => a[1] - b[1]), [[5000, 2000], [5000, 5000]]);
            return { bytes: encodeDxf(combined), sizeChecks: [] };
        },
    }, signal, state);
    assert.equal(result.status, "draft");
    assert.deepEqual(io.calls.filter(call => Array.isArray(call) && call[0] === "交付"),
        [["交付", "draft", { name: front.name, bytes: encodeDxf(combined) }]]);
});


test("PNG 可分别渲染，按选中的产物顺序打包，下载失败可复用产物", async () => {
    const downloads: { blob: Blob; name: string }[] = [];
    let renders = 0;
    let failDownload = true;
    const io = fixture(async ({ tools }) => {
        assert.equal((await tools.cad_render_png.execute({ includeLayers: ["家具"] }, signal)).ok, false);
        assert.match((await tools.cad_render_png.execute({ layer: "不存在" }, signal)).error ?? "", /缺少图层/);
        const ids: string[] = [];
        for (const input of [{}, { layer: "F02" }, { layer: "F01" }]) {
            const rendered = await tools.cad_render_png.execute(input, signal);
            assert.ok(rendered.ok, rendered.error);
            ids.push((rendered.result as { artifactId: string }).artifactId);
        }
        const inspected = await tools.cad_inspect.execute({}, signal);
        const { pngArtifacts } = inspected.result as { pngArtifacts: Record<string, unknown>[] };
        assert.deepEqual(pngArtifacts.map(item => item.artifactId), ids);
        assert.equal(pngArtifacts.some(item => "bytes" in item), false);
        assert.equal(downloads.length, 0);
        assert.match((await tools.cad_download_artifacts.execute({ artifactIds: [ids[2], "失效"] }, signal)).error ?? "", /失效/);
        assert.equal(downloads.length, 0);
        const selected = { artifactIds: [ids[2], ids[1]] };
        assert.match((await tools.cad_download_artifacts.execute(selected, signal)).error ?? "", /下载失败/);
        failDownload = false;
        const delivered = await tools.cad_download_artifacts.execute(selected, signal);
        assert.deepEqual(delivered, { ok: true, result: { name: "原图-图纸.zip", files: ["._楼层.png", "._楼层-2.png"], delivery: "已发起 ZIP 下载" } });
        return { text: "完成两层下载" };
    });
    const result = await runCadTask({ prompt: "按指定次序下载两张 PNG" }, {
        ...io,
        async generateDxf(recipe, _units, _signal, source) {
            assert.equal(source, original);
            if (JSON.parse(recipe)[0].args[0] === "不存在") throw new Error("缺少图层");
            return { bytes: original.bytes, sizeChecks: [] };
        },
        async renderPng(file) {
            if (renders === 0) assert.equal(file, original);
            return { name: "./楼层.png", bytes: new Uint8Array([++renders]).buffer };
        },
        downloadArtifact(blob, name) {
            if (failDownload) throw new Error("下载失败");
            downloads.push({ blob, name });
        },
    }, signal);
    assert.equal(result.status, "answered");
    assert.equal(renders, 3);
    assert.equal(downloads.length, 1);
    const [{ blob, name }] = downloads;
    assert.equal(name, "原图-图纸.zip");
    assert.equal(blob.type, "application/zip");
    const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    assert.deepEqual(Object.entries(entries).map(([name, bytes]) => [name, ...bytes]), [["._楼层.png", 3], ["._楼层-2.png", 2]]);
});

test("停止渲染后续做可找到成功产物，取消中的 PNG 不登记", async () => {
    const controller = new AbortController();
    const state: CadTaskState = { file: original, loaded: { space: "Model", counts: { Line: 1 } }, completed: 1, plan: { ...plan, steps: plan.steps.slice(0, 1) } };
    let artifactId = "";
    let renders = 0;
    const io = fixture(async ({ tools }) => {
        assert.match((await tools.cad_render_png.execute({ revision: 0 }, signal)).error ?? "", /revision 为 1/);
        const rendered = await tools.cad_render_png.execute({ revision: 1 }, signal);
        assert.ok(rendered.ok, rendered.error);
        artifactId = (rendered.result as { artifactId: string }).artifactId;
        await tools.cad_render_png.execute({ revision: 1 }, signal);
        assert.fail("取消的渲染应中止任务");
    });
    const stopped = { ...io, async renderPng() {
        if (++renders === 2) controller.abort(new Error("已停止"));
        return { name: "原图.png", bytes: new Uint8Array([renders]).buffer };
    } };
    await assert.rejects(runCadTask({ prompt: "渲染两次" }, stopped, controller.signal, state), /已停止/);
    let delivered = false;
    const resumed = fixture(async ({ tools }) => {
        const inspected = await tools.cad_inspect.execute({}, signal);
        assert.deepEqual((inspected.result as { pngArtifacts: unknown[] }).pngArtifacts, [{ artifactId, name: "原图.png", source: "原图.dxf", revision: 1 }]);
        assert.ok((await tools.cad_download_artifacts.execute({ artifactIds: [artifactId] }, signal)).ok);
        assert.ok((await tools.cad_finish_plan.execute({ revision: 1 }, signal)).ok);
        return { text: "已交付 PNG" };
    });
    const result = await runCadTask({ prompt: "继续下载已生成的图片" }, { ...resumed, downloadArtifact() { delivered = true; } }, signal, state);
    assert.equal(delivered, true);
    assert.equal(result.status, "saved");
});

test("按实际标高剖切 GLB，校验后支持分层 PNG 导出", async () => {
    const cuts = [{ elevationM: 3, layer: "F01" }, { elevationM: 4, layer: "F02" }];
    const section = { kind: "section_glb", attachmentId: "model", name: "分层", mode: "new", cuts, delivery: "draft" };
    const sections = [
        [[10000, -5000], [11333.333, -5000]],
        [[10000, -5000], [10666.667, -5000]],
    ];
    const dxf = (items: typeof cuts) => ["0", "SECTION", "2", "ENTITIES", ...items.flatMap(({ layer }) => [
        "0", "LINE", "8", layer, "10", "10000", "20", "-5000", "11", "11333.333", "21", "-5000",
    ]), "0", "ENDSEC", "0", "EOF", ""].join("\n");
    const io = fixture(async ({ tools }) => {
        const surfaces = await tools.cad_find_model_surfaces.execute({ attachmentId: "slab", minimumSurfaceAreaM2: 2 }, signal);
        assert.deepEqual(surfaces, { ok: true, result: { name: "楼板.glb", unit: "m", surfaces: [{ elevationM: 2, upwardFaceAreaM2: 3 }] } });
        assert.equal((await tools.cad_render_png.execute({}, signal)).ok, false);
        await tools.cad_inspect.execute({}, signal);
        const empty = await tools.cad_submit_dxf.execute({ candidate: { ...section, cuts: [...cuts, { elevationM: 8, layer: "F03" }] } }, signal);
        assert.match(empty.error ?? "", /8 m 处没有剖切交线（F03）/);
        assert.deepEqual(io.calls, []);
        const result = await tools.cad_submit_dxf.execute({ candidate: section }, signal);
        assert.ok(result.ok, result.error);
        assert.deepEqual((result.result as { section: unknown }).section, {
            source: "建筑.glb", cuts: cuts.map(cut => ({ ...cut, lineSegments: 1 })),
        });
        const rendered = await tools.cad_render_png.execute({ layer: "F02" }, signal);
        assert.ok(rendered.ok, rendered.error);
        const { artifactId } = rendered.result as { artifactId: string };
        assert.deepEqual(rendered.result, { artifactId, name: "分层-F02.png", source: "分层.dxf", revision: 0, layer: "F02", status: "已生成 PNG" });
        assert.equal(io.calls.includes("下载 PNG"), false);
        const downloaded = await tools.cad_download_artifacts.execute({ artifactIds: [artifactId] }, signal);
        assert.deepEqual(downloaded, { ok: true, result: { name: "分层-F02.png", files: ["分层-F02.png"], delivery: "已发起 PNG 下载" } });
        return { text: "已生成两层剖切。" };
    }, null);
    const result = await runCadTask({ prompt: "剖切并导出二层 PNG" }, {
        ...io,
        async readAttachment(id) { return { name: id === "slab" ? "楼板.glb" : "建筑.glb", bytes: triangleGlb(undefined, id === "slab") }; },
        async generateDxf(recipe, units, _signal, source) {
            const steps = JSON.parse(recipe);
            if (source) {
                assert.equal(readDxfText(source.bytes), dxf(cuts));
                assert.deepEqual(steps, [{ target: "modelspace", method: "keep_drawing_layer", args: ["F02"] }]);
                return { bytes: encodeDxf(dxf(cuts.slice(1))), sizeChecks: [] };
            }
            assert.equal(units, 4);
            assert.deepEqual(steps, cuts.map((cut, i) => ({ target: "modelspace", method: "add_projected_view", args: [cut.layer, [sections[i]]] })));
            return { bytes: encodeDxf(dxf(cuts)), sizeChecks: [] };
        },
        async renderPng(file) {
            assert.equal(file.name, "分层-F02.dxf");
            assert.equal(readDxfText(file.bytes), dxf(cuts.slice(1)));
            io.calls.push("渲染 PNG");
            return { name: "分层-F02.png", bytes: new Uint8Array([2]).buffer };
        },
        downloadArtifact(blob, name) {
            assert.equal(blob.type, "image/png");
            assert.equal(name, "分层-F02.png");
            io.calls.push("下载 PNG");
        },
    }, signal);
    assert.equal(result.status, "draft");
    assert.deepEqual(io.calls, [["试开", "分层.dxf", dxf(cuts)], "渲染 PNG", "下载 PNG", ["交付", "draft", { name: "分层.dxf", bytes: encodeDxf(dxf(cuts)) }], "释放预览"]);
});


test("CAD Agent 使用自定义角度生成斜视 DXF，回执保留实际角度", async () => {
    const view = { azimuthDeg: 45, elevationDeg: 30 };
    const vertices = [[3535.534, -3571.25], [4949.747, -4278.357], [3535.534, -973.174]];
    const segments = [[vertices[0], vertices[1]], [vertices[1], vertices[2]], [vertices[2], vertices[0]]];
    const dxf = ["0", "SECTION", "2", "ENTITIES", ...segments.flatMap(([a, b]) => [
        "0", "LINE", "8", "GLB_OBLIQUE", "10", a[0], "20", a[1], "11", b[0], "21", b[1],
    ]), "0", "ENDSEC", "0", "EOF", ""].join("\n");
    const io = fixture(async ({ tools }) => {
        await tools.cad_inspect.execute({}, signal);
        const candidate = { kind: "project_glb", attachmentId: "model", name: "斜视", view, delivery: "draft" };
        assert.equal(tools.cad_submit_dxf.inputSchema.safeParse({ candidate: { ...candidate, view: { ...view, elevationDeg: 91 } } }).success, false);
        const result = await tools.cad_submit_dxf.execute({ candidate }, signal);
        assert.ok(result.ok, result.error);
        assert.deepEqual((result.result as { projection: unknown }).projection, {
            source: "建筑.glb", view, mode: "new", layer: "GLB_OBLIQUE", unit: "mm", lineSegments: 3, hiddenLines: "included",
        });
        return { text: "已生成斜视。" };
    }, null);
    const result = await runCadTask({ prompt: "生成方位角 45 度、俯视角 30 度的斜视 DXF" }, {
        ...io,
        async readAttachment() { return { name: "建筑.glb", bytes: triangleGlb() }; },
        async generateDxf(recipe, units) {
            const [step] = JSON.parse(recipe);
            assert.equal(step.method, "add_projected_view");
            const [layer, projected] = step.args as [string, number[][][]];
            const key = (line: number[][]) => line.map(point => point.join(",")).sort().join("/");
            assert.equal(layer, "GLB_OBLIQUE");
            assert.deepEqual(projected.map(key).sort(), segments.map(key).sort());
            assert.equal(units, 4);
            return { bytes: encodeDxf(dxf), sizeChecks: [] };
        },
    }, signal);
    assert.equal(result.status, "draft");
    assert.match(result.summary, /方位角 45°、俯视角 30°/);
});

for (const view of ["front", { azimuthDeg: 45, elevationDeg: 30 }] as const) {
    test(`GLB 投影产物与直接出图使用相同的裁剪线段 (${JSON.stringify(view)})`, async () => {
        const args = { attachmentId: "model", view, boundsM: { min: [10.5, 2, 5], max: [11.5, 5, 5] } };
        const candidate = { kind: "project_glb", name: "局部", delivery: "draft" };
        let projectionId = "";
        const recipes: string[] = [];
        let reads = 0;
        const io = fixture(async ({ tools }) => {
            const extracted = await tools.cad_extract_model_edges.execute({ attachmentId: args.attachmentId }, signal);
            assert.ok(extracted.ok, extracted.error);
            const world = extracted.result as { edgeSetId: string; boundsM: unknown; unit: string; lineSegments: number };
            assert.deepEqual(world.boundsM, { min: [10, 2, 5], max: [12, 5, 5] });
            assert.equal(world.unit, "m");
            assert.equal(world.lineSegments, 3);
            const clipped = await tools.cad_clip_model_edges.execute({ edgeSetId: world.edgeSetId, boundsM: args.boundsM }, signal);
            assert.ok(clipped.ok, clipped.error);
            const cropped = clipped.result as { edgeSetId: string; boundsM: unknown };
            assert.deepEqual(cropped.boundsM, { min: [10.5, 2, 5], max: [11.5, 4.25, 5] });
            const projected = await tools.cad_project_model_edges.execute({ edgeSetId: cropped.edgeSetId, view }, signal);
            assert.ok(projected.ok, projected.error);
            const { projectionId: id, ...summary } = projected.result as { projectionId: string } & Record<string, unknown>;
            projectionId = id;
            assert.deepEqual(summary, {
                ...args, boundsM: cropped.boundsM, edgeSetId: cropped.edgeSetId, source: "无名网格.glb", unit: "mm", lineSegments: 2, hiddenLines: "included",
                bounds: view === "front" ? { min: [10500, 2000], max: [11500, 4250] }
                    : { min: [3889.087, -4101.58], max: [4596.194, -1799.47] },
            });
            assert.deepEqual(io.calls, []);
            assert.equal(tools.cad_submit_dxf.inputSchema.safeParse({ candidate: { ...candidate, ...args, projectionId } }).success, false);
            await tools.cad_inspect.execute({}, signal);
            const submitted = await tools.cad_submit_dxf.execute({ candidate: { ...candidate, projectionId } }, signal);
            assert.ok(submitted.ok, submitted.error);
            return { text: "" };
        }, null);
        const runtime = {
            ...io,
            async readAttachment() { reads++; return { name: "无名网格.glb", bytes: triangleGlb(undefined, false, false) }; },
            async generateDxf(recipe: string) {
                recipes.push(recipe);
                const [{ method, args: [layer, segments] }] = JSON.parse(recipe) as { method: string; args: [string, number[][][]] }[];
                assert.equal(method, "add_projected_view");
                const dxf = ["0", "SECTION", "2", "ENTITIES", ...segments.flatMap(([a, b]) => [
                    "0", "LINE", "8", layer, "10", a[0], "20", a[1], "11", b[0], "21", b[1],
                ]), "0", "ENDSEC", "0", "EOF", ""].join("\n");
                return { bytes: encodeDxf(dxf), sizeChecks: [] };
            },
        };
        assert.equal((await runCadTask({ prompt: "试算并生成局部图" }, runtime, signal)).status, "draft");
        assert.equal(reads, 1);
        const fresh = await runCadTask({ prompt: "直接生成局部图" }, { ...runtime, async runAgent({ tools }) {
            await tools.cad_inspect.execute({}, signal);
            const expired = await tools.cad_submit_dxf.execute({ candidate: { ...candidate, projectionId } }, signal);
            assert.match(expired.error ?? "", /此投影产物已失效.*重新提取/);
            assert.equal(recipes.length, 1);
            const submitted = await tools.cad_submit_dxf.execute({ candidate: { ...candidate, ...args } }, signal);
            assert.ok(submitted.ok, submitted.error);
            return { text: "" };
        } }, signal);
        assert.equal(fresh.status, "draft");
        assert.equal(reads, 2);
        assert.equal(recipes.length, 2);
        assert.equal(recipes[0], recipes[1]);
        assert.equal(JSON.parse(recipes[0])[0].args[1].length, 2);
    });
}

test("GLB 提线遇到无效文件、范围或取消时保留原草稿，取消的产物不可提交", async () => {
    const state: CadTaskState = { completed: 0 };
    const controller = new AbortController();
    let checked = false;
    const io = fixture(async ({ tools }) => {
        const extract = tools.cad_extract_model_edges;
        const invalid = await extract.execute({ attachmentId: "invalid" }, signal);
        assert.match(invalid.error ?? "", /截断\.glb.*有效的 GLB/);
        const extracted = await extract.execute({ attachmentId: "model" }, signal);
        assert.ok(extracted.ok, extracted.error);
        const { edgeSetId } = extracted.result as { edgeSetId: string };
        const reversed = await tools.cad_clip_model_edges.execute({ edgeSetId, boundsM: { min: [1, 0, 0], max: [0, 1, 1] } }, signal);
        assert.match(reversed.error ?? "", /空间范围无效/);
        const empty = await tools.cad_clip_model_edges.execute({ edgeSetId, boundsM: { min: [0, 0, 0], max: [1, 1, 1] } }, signal);
        assert.match(empty.error ?? "", /指定空间范围.*没有可用/);
        const stale = await tools.cad_project_model_edges.execute({ edgeSetId: "失效", view: "top" }, signal);
        assert.match(stale.error ?? "", /已失效.*重新提取/);
        await assert.rejects(extract.execute({ attachmentId: "cancel" }, controller.signal), /取消提线/);
        assert.equal(state.edgeSets?.size, 1);
        checked = true;
        return { text: "已检查" };
    });
    const result = await runCadTask({ prompt: "只检查投影范围" }, { ...io, async readAttachment(id) {
        if (id === "invalid") return { name: "截断.glb", bytes: new ArrayBuffer(0) };
        if (id === "cancel") controller.abort(new Error("取消提线"));
        return { name: "建筑.glb", bytes: triangleGlb() };
    } }, signal, state);
    assert.equal(result.status, "answered");
    assert.equal(checked, true);
    assert.equal(state.projections, undefined);
    assert.deepEqual(io.calls, []);
});


test("CAD Agent 将支撑楼板上的桌子叠加到分层 DXF，并把两个图层一起导出 PNG", async () => {
    const nodes = [{ name: "楼板", mesh: 0 }, { name: "墙", mesh: 1 }, { name: "咖啡桌", mesh: 0, translation: [0, 0.75, 0], scale: [0.25, 1, 0.25] }];
    const positions = [0, 0, 0, 4, 0, 0, 0, 0, -4, 0, 0, 0, 4, 0, 0, 0, 4, 0];
    const bytes = glb({
        asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: nodes.map((_, index) => index) }], nodes,
        buffers: [{ byteLength: positions.length * 4 }],
        bufferViews: [0, 36].map(byteOffset => ({ buffer: 0, byteOffset, byteLength: 36 })),
        accessors: [0, 1].map(bufferView => ({ bufferView, componentType: 5126, count: 3, type: "VEC3" })),
        meshes: [0, 1].map(POSITION => ({ primitives: [{ attributes: { POSITION } }] })),
    }, positions);
    const furnitureLayer = "F01_FURNITURE";
    const cut = { floorElevationM: 0, elevationM: 1.2, layer: "F01" };
    const candidate = {
        kind: "section_glb", attachmentId: "model", name: "首层", mode: "new", delivery: "draft",
        cuts: [cut], furniture: { floorElevationsM: [0] },
    };
    const wall = [[[0, 0], [2800, 0]]];
    const table = [[[0, 0], [1000, 0]], [[1000, 0], [0, 1000]], [[0, 1000], [0, 0]]];
    const dxf = ["0", "SECTION", "2", "ENTITIES", ...[wall, table].flatMap((lines, index) => lines.flatMap(([a, b]) => [
        "0", "LINE", "8", index ? furnitureLayer : cut.layer, "10", a[0], "20", a[1], "11", b[0], "21", b[1],
    ])), "0", "ENDSEC", "0", "EOF", ""].join("\n");
    const io = fixture(async ({ tools }) => {
        const floorCandidates = await tools.cad_find_model_surfaces.execute({ attachmentId: "model", minimumSurfaceAreaM2: 0.25 }, signal);
        assert.deepEqual(floorCandidates, { ok: true, result: { name: "楼层模型.glb", unit: "m", surfaces: [{ elevationM: 0, upwardFaceAreaM2: 8 }] } });
        await tools.cad_inspect.execute({}, signal);
        const invalid = await tools.cad_submit_dxf.execute({ candidate: { ...candidate, cuts: [{ ...cut, floorElevationM: 4 }] } }, signal);
        assert.match(invalid.error ?? "", /已确认的 floorElevationM/);
        const result = await tools.cad_submit_dxf.execute({ candidate }, signal);
        assert.ok(result.ok, result.error);
        assert.deepEqual((result.result as { section: unknown }).section, {
            source: "楼层模型.glb", cuts: [{ ...cut, lineSegments: 1, furniture: { layer: furnitureLayer, itemCount: 1, lineSegments: 3 } }],
            unassignedParts: [],
        });
        const rendered = await tools.cad_render_png.execute({ layer: cut.layer, includeLayers: [furnitureLayer] }, signal);
        assert.ok(rendered.ok, rendered.error);
        assert.deepEqual((rendered.result as { includeLayers: string[] }).includeLayers, [furnitureLayer]);
        return { text: "" };
    }, null);
    const result = await runCadTask({ prompt: "首层带家具平面图和 PNG" }, { ...io,
        async readAttachment() { return { name: "楼层模型.glb", bytes }; },
        async generateDxf(recipe, _units, _signal, source) {
            const [step] = JSON.parse(recipe);
            if (source) {
                assert.deepEqual(step, { target: "modelspace", method: "keep_drawing_layer", args: [cut.layer, [furnitureLayer]] });
                assert.equal(readDxfText(source.bytes), dxf);
            } else {
                assert.equal(step.method, "add_projected_view");
                const key = (line: number[][]) => line.map(point => point.join(",")).sort().join("/");
                const [layer, section, [furnitureName, overlay]] = step.args;
                assert.equal(layer, cut.layer);
                assert.equal(furnitureName, furnitureLayer);
                assert.deepEqual(section.map(key), wall.map(key));
                assert.deepEqual(overlay.map(key).sort(), table.map(key).sort());
            }
            return { bytes: encodeDxf(dxf), sizeChecks: [] };
        },
        async renderPng(file) {
            assert.equal(file.name, "首层-F01.dxf");
            return { name: "首层-F01.png", bytes: new ArrayBuffer(1) };
        },
    }, signal);
    assert.equal(result.status, "draft");
});
