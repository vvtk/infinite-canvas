import assert from "node:assert/strict";
import { test } from "node:test";
import { BoxGeometry, Group, Mesh, PlaneGeometry, type Object3D } from "three";
import { inspectLoadedModel } from "./model-stats";
import { probeGeometry } from "../viewer/geometry-probe";
import { createSketchupTask, planSchema } from "./task";
import { inspectGlbMaterials } from "./glb-materials";
import { createTaskTools, importArtifact } from "./task-tools";
import { toolLabels, traceSketchupTools } from "./tool-trace";
import { createNodeAgentProgress, nodeProgress, type AgentPart, type AgentAttachment } from "@infinite-canvas/plugin-sdk";

import { createSectionPreview, type ViewerBridge } from "./viewer-bridge";

const active = new AbortController().signal;

test("临时剖切在保存或本轮结束时恢复，不受其他会话停止影响", () => {
    const preview = createSectionPreview();
    const run = new AbortController();
    const cut = preview.change(null, { axis: "y", offset: 0.52 }, run.signal);
    assert.deepEqual(cut, { axis: "y", offset: 0.52, reversed: false });
    preview.change(cut, { axis: "x" }, run.signal);
    assert.equal(preview.restore(active), undefined);
    run.abort();
    assert.equal(preview.restore(run.signal), null);
    const manual = { axis: "z", offset: 0.3, reversed: true } as const;
    preview.change(manual, { axis: "y" }, active);
    assert.deepEqual(preview.restore(), manual);
    assert.equal(preview.restore(active), undefined);
});

test("明确保留、关闭剖切或导入新模型后不再还原旧切面", () => {
    const preview = createSectionPreview();
    const cut = preview.change(null, { axis: "y" }, active);
    assert.deepEqual(preview.change(cut, { axis: "x" }, active, true), { axis: "x", offset: 0.5, reversed: false });
    assert.equal(preview.restore(active), undefined);
    preview.change(cut, { axis: "x" }, active);
    assert.equal(preview.change(cut, null, active), null);
    assert.equal(preview.restore(active), undefined);
    preview.change(cut, { axis: "x" }, active);
    preview.clear();
    assert.equal(preview.restore(active), undefined);
});

const makeStep = (id: string, operation: ReturnType<typeof planSchema.parse>["steps"][number]["operation"]) => ({ id, operation, title: id, expected: `${id} 产出` });
const part = { id: "seat", name: "座面", shape: "box", size: [500, 50, 500] };
const dxf: AgentAttachment = { id: "upload:history", name: "cinema-seat-row.dxf", mimeType: "application/dxf", source: "upload", storageKey: "history" };
const skp: AgentAttachment = { ...dxf, id: "upload:reference", name: "seat.skp", storageKey: "reference" };

function fixture(options: {
    saveArtifact?: ViewerBridge["saveArtifact"];
    inspectCurrent?: ViewerBridge["inspectCurrent"];
    probeCurrent?: ViewerBridge["probeCurrent"];
    fail?: boolean;
    abort?: AbortController;
    model?: ArrayBuffer;
    previous?: ArrayBuffer;
    saved?: ArrayBuffer;
    history?: ArrayBuffer;
} = {}) {
    const task = createSketchupTask(() => {}, options.saveArtifact);
    const attempts: { name: string; preset?: "top" }[] = [];
    const bytes = new ArrayBuffer(12);
    const generated: string[][] = [];
    const merges: Array<{ base: string; additions: string[] }> = [];
    let scene = "原模型.glb";
    const bridge = {
        async inspectCurrent(target, signal) {
            signal.throwIfAborted();
            if (!options.inspectCurrent) throw new Error("当前查看器未打开模型。");
            return options.inspectCurrent(target, signal);
        },
        async probeCurrent(segments, signal) {
            signal.throwIfAborted();
            if (!options.probeCurrent) throw new Error("当前查看器未打开模型。");
            return options.probeCurrent(segments, signal);
        },
        async readGlb(source, signal) {
            signal.throwIfAborted();
            if (source === "previous" && options.previous) return { name: "原建筑.skp", bytes: options.previous };
            if (!options.model) throw new Error("当前模型无法读取");
            return { name: scene, bytes: options.model };
        },
        async importModel(file, signal, preset) {
            signal.throwIfAborted();
            attempts.push({ name: file.name, preset });
            if (options.fail && attempts.length === 1) throw new Error("导入失败");
            scene = file.name;
            return {
                model: { name: scene, mimeType: file.type, pending: true },
                previousModelName: null,
                view: {
                    camera: { projection: "orthographic", position: [0, 1, 0], target: [0, 0, 0], height: 1, zoom: 1 },
                    display: { background: true, materials: true, shadows: false, wireframe: false, section: null },
                    selection: null, tool: "orbit",
                },
            };
        },
    } satisfies Pick<ViewerBridge, "importModel" | "readGlb" | "inspectCurrent" | "probeCurrent"> as ViewerBridge;
    const tools = createTaskTools({
        task, active: options.abort?.signal ?? active, bridge: () => bridge, attachments: [dxf, skp],
        getSavedModel: () => ({ name: "节点建筑.skp", storageKey: "saved" }),
        readAttachment: async reference => {
            if (reference.storageKey === dxf.storageKey) return new Blob([bytes]);
            if (reference.storageKey === skp.storageKey && options.history) return new Blob([options.history]);
            if (reference.storageKey === "saved" && options.saved) return new Blob([options.saved]);
            throw new Error("附件已失效");
        },
        readModel: async file => file.arrayBuffer(),
        generate: async (request, signal) => {
            if (options.abort) {
                options.abort.abort(new Error("停止转换"));
                signal.throwIfAborted();
            }
            if (request.format === "agent-merge") {
                merges.push({ base: request.base.name, additions: request.additions.map(model => model.name) });
            }
            const ids = request.format === "agent-model" ? request.recipe.parts.map(({ id }) => id) : [];
            generated.push(ids);
            return { bytes, stats: { unit: "m", dimensions: [0.5, 0, 0.5], bounds: { min: [0, 0, 0], max: [0.5, 0, 0.5] }, meshes: 0, lineSegments: 1, parts: [], triangles: 0 }, assumptions: [], planar: request.format === "agent-dxf" };
        },
    });
    async function call(name: keyof typeof tools, input: unknown) {
        const definition = tools[name];
        return definition.execute(definition.inputSchema.parse(input), active);
    }
    return { task, bridge, attempts, generated, merges, call, currentScene: () => scene };
}

function getArtifactId(result: Awaited<ReturnType<ReturnType<typeof fixture>["call"]>>) {
    assert.ok(result.ok);
    const id = (result.result as { artifactId?: unknown }).artifactId;
    assert.equal(typeof id, "string");
    return id as string;
}

test("模型可按参考图制定分析和分部件步骤，暂停后修订并续做", async () => {
    const { call, task, generated } = fixture();
    const analysis = makeStep("图片尺寸推导", "analysis");
    const body = makeStep("座面", "generate_glb");
    const back = makeStep("靠背", "generate_glb");
    const importStep = makeStep("打开", "import_model");
    assert.ok((await call("sketchup_plan", { goal: "参考图座椅", steps: [analysis, body, importStep] })).ok);
    const recipe = { stepId: body.id, name: "座椅", parts: [part], assumptions: [] };
    assert.equal((await call("sketchup_generate_glb", recipe)).ok, false);
    assert.ok((await call("sketchup_complete_analysis", { stepId: analysis.id, evidence: "图片显示矩形座面，已知宽 500 mm。" })).ok);
    assert.ok((await call("sketchup_pause", { reason: "需要座面深度。" })).ok);
    assert.equal((await call("sketchup_generate_glb", recipe)).ok, false);
    task.begin();
    assert.equal((await call("sketchup_plan", { goal: "参考图座椅", steps: [body, analysis, importStep] })).ok, false);
    assert.ok((await call("sketchup_plan", { goal: "参考图座椅", steps: [analysis, body, back, importStep] })).ok);
    const baseArtifactId = getArtifactId(await call("sketchup_generate_glb", recipe));
    const artifactId = getArtifactId(await call("sketchup_generate_glb", { ...recipe, stepId: back.id, baseArtifactId, parts: [{ ...part, id: "back" }], assumptions: ["靠背颜色按图片估算"] }));
    assert.deepEqual(generated, [["seat"], ["seat", "back"]]);
    assert.equal(task.snapshot()?.done, false);
    assert.ok((await call("sketchup_import_model", { stepId: importStep.id, artifactId })).ok);
    assert.equal(task.snapshot()?.done, true);
});

test("历史 DXF 可直接转换，导入失败后复用原产物并打开顶视图", async () => {
    const { task, call, bridge, attempts, generated, currentScene } = fixture({ fail: true });
    const convert = makeStep("直接转换", "convert_dxf_to_glb");
    const importStep = makeStep("打开顶视图", "import_model");
    assert.ok((await call("sketchup_plan", { goal: dxf.name, steps: [convert, importStep] })).ok);
    const artifactId = getArtifactId(await call("sketchup_convert_dxf_to_glb", { stepId: convert.id, attachmentId: dxf.id }));
    assert.equal((await call("sketchup_import_model", { artifactId, stepId: importStep.id })).ok, false);
    assert.equal(task.snapshot()?.done, false);
    assert.equal(currentScene(), "原模型.glb");
    assert.deepEqual(task.snapshot()?.retry, { artifactId, stepId: importStep.id });
    task.begin();
    assert.ok((await importArtifact(task, bridge, artifactId, importStep.id, active)).ok);
    assert.deepEqual(attempts, Array.from({ length: 2 }, () => ({ name: "cinema-seat-row.glb", preset: "top" })));
    assert.equal(generated.length, 1);
    assert.equal(task.snapshot()?.done, true);
    assert.throws(() => createSketchupTask(() => {}).artifact(artifactId), /当前任务/);
});

test("只在最终 GLB 验收后保存，失败或取消后复用同一产物", async () => {
    const snapshots: File[] = [];
    const { task, call, attempts, generated } = fixture({ saveArtifact: async (file, signal) => {
        signal.throwIfAborted();
        snapshots.push(file);
        if (snapshots.length === 1) throw new Error("节点写入失败");
    } });
    const steps = [makeStep("初稿", "generate_glb"), makeStep("预览", "import_model"), makeStep("最终稿", "generate_glb"),
        makeStep("最终导入", "import_model"), makeStep("验收", "analysis")];
    assert.ok((await call("sketchup_plan", { goal: "生成并验收座面", steps })).ok);
    for (const [build, importStep] of [[steps[0], steps[1]], [steps[2], steps[3]]]) {
        const artifactId = getArtifactId(await call("sketchup_generate_glb", { stepId: build.id, name: build.id, parts: [part], assumptions: [] }));
        assert.ok((await call("sketchup_import_model", { artifactId, stepId: importStep.id })).ok);
        assert.equal(snapshots.length, 0);
        assert.equal(task.snapshot()?.done, false);
    }
    const verified = await task.step("验收", "analysis", active, async () => ({ ok: true, result: { verified: true } }));
    assert.equal(verified.ok, false);
    assert.equal(task.snapshot()?.done, false);
    assert.equal(task.snapshot()?.retrySave, true);
    assert.match(task.snapshot()?.reason ?? "", /节点写入失败/);
    assert.equal(snapshots[0].name, "最终稿.glb");
    await assert.rejects(task.saveFinal(AbortSignal.abort(new Error("停止保存"))), /停止保存/);
    assert.equal(snapshots.length, 1);
    assert.equal(task.snapshot()?.retrySave, true);
    assert.ok((await task.saveFinal(active)).ok);
    assert.equal(task.snapshot()?.done, true);
    assert.equal(task.snapshot()?.retrySave, undefined);
    assert.equal(snapshots[1], snapshots[0]);
    assert.equal(generated.length, 2);
    assert.equal(attempts.length, 2);
});

test("纯文字任务可以直接从建模开始，停止转换不推进步骤或导入", async () => {
    const text = fixture();
    const build = makeStep("建长方体", "generate_glb");
    const view = makeStep("打开", "import_model");
    assert.ok((await text.call("sketchup_plan", { goal: "500 毫米座面", steps: [build, view] })).ok);
    const artifactId = getArtifactId(await text.call("sketchup_generate_glb", { stepId: build.id, name: "座面", parts: [part], assumptions: [] }));
    assert.ok((await text.call("sketchup_import_model", { stepId: view.id, artifactId })).ok);
    const stopped = fixture({ abort: new AbortController() });
    const convert = makeStep("转换", "convert_dxf_to_glb");
    await stopped.call("sketchup_plan", { goal: "转换图纸", steps: [convert, view] });
    await assert.rejects(stopped.call("sketchup_convert_dxf_to_glb", { stepId: convert.id, attachmentId: dxf.id }), /停止转换/);
    assert.deepEqual(stopped.task.snapshot()?.completed, {});
    assert.deepEqual(stopped.attempts, []);
});


test("直接检查当前场景，并按原始名称或选中构件返回世界坐标尺寸", async () => {
    const root = new Group();
    root.position.set(10, 5, -3);
    const parent = new Group();
    parent.position.set(2, 3, 4);
    root.add(parent);
    const mesh = new Mesh(new BoxGeometry(2, 4, 6));
    mesh.name = "核心筒_门头";
    parent.add(mesh);
    const names = new Map<Object3D, string>([[mesh, "核心筒 门头"]]);
    let selected: Object3D | undefined;
    const { call } = fixture({
        inspectCurrent: async target => ({ name: "原模型.glb", ...inspectLoadedModel(root, names, target, selected) }),
    });
    const current = await call("sketchup_inspect_model", {});
    assert.ok(current.ok);
    const stats = {
        name: "原模型.glb", unit: "m", dimensions: [2, 4, 6], bounds: { min: [11, 6, -2], max: [13, 10, 4] },
        meshes: 1, triangles: 12, lineSegments: 0,
    };
    assert.deepEqual(current.result, { ...stats, partName: null, parts: ["核心筒 门头"] });
    assert.deepEqual(await call("sketchup_inspect_model", { source: { type: "current" } }), current);
    const target = { name: "核心筒 门头" };
    const measured = await call("sketchup_inspect_model", { target });
    assert.ok(measured.ok);
    assert.deepEqual(measured.result, { ...stats, partName: target.name, parts: [] });
    const absent = await call("sketchup_inspect_model", { target: "selection" });
    assert.equal(absent.ok, false);
    assert.match(absent.error, /没有选中/);
    const missing = await call("sketchup_inspect_model", { target: { name: "不存在" } });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /找不到/);
    const duplicate = mesh.clone();
    duplicate.position.x = 5;
    parent.add(duplicate);
    names.set(duplicate, target.name);
    const ambiguous = await call("sketchup_inspect_model", { target });
    assert.equal(ambiguous.ok, false);
    assert.match(ambiguous.error, /找到 2 个/);
    const batch = await call("sketchup_inspect_model", { target: { names: [target.name, "不存在", target.name] } });
    assert.ok(batch.ok);
    assert.deepEqual(batch.result, {
        name: stats.name, unit: "m", missingParts: ["不存在"], partBounds: [
            { partName: target.name, measurement: { bounds: stats.bounds, dimensions: stats.dimensions } },
            { partName: target.name, measurement: { bounds: { min: [16, 6, -2], max: [18, 10, 4] }, dimensions: stats.dimensions } },
        ],
    });
    selected = mesh;
    assert.deepEqual(await call("sketchup_inspect_model", { target: "selection" }), measured);
    const noModel = await fixture().call("sketchup_inspect_model", {});
    assert.equal(noModel.ok, false);
    assert.match(noModel.error, /未打开模型/);
});

test("几何探测按有限世界坐标线段测量门头缺口和修补件", async () => {
    const root = new Group();
    const floor = new Group();
    floor.position.set(10, 5, -3);
    root.add(floor);
    const door = new Mesh(new PlaneGeometry(2, 2));
    floor.add(door);
    const fill = new Mesh(new PlaneGeometry(2, 1));
    fill.position.y = 1.5;
    fill.rotation.y = Math.PI;
    const names = new Map<Object3D, string>([[door, "门扇"], [fill, "门头修补件"]]);
    const { call, task } = fixture({
        probeCurrent: async (segments, signal) => ({ name: "原模型.glb", ...probeGeometry(root, names, segments, signal) }),
    });
    const steps = [makeStep("probe", "probe_geometry"), makeStep("build", "generate_glb"), makeStep("view", "import_model")];
    assert.ok((await call("sketchup_plan", { goal: "补门头", steps })).ok);
    const segments = [
        { id: "门头", from: [10, 6.5, -2], to: [10, 6.5, -4] },
        { id: "门扇", from: [10, 5, -2], to: [10, 5, -4] },
        { id: "到门前", from: [10, 5, -2], to: [10, 5, -2.5] },
    ];
    const invalid = await call("sketchup_probe_geometry", { stepId: "probe", segments: [{ ...segments[0], to: segments[0].from }] });
    assert.equal(invalid.ok, false);
    assert.match(invalid.error, /两个不同/);
    assert.equal(Object.hasOwn(task.snapshot()!.completed, "probe"), false);
    const open = await call("sketchup_probe_geometry", { stepId: "probe", segments });
    assert.ok(open.ok);
    assert.equal(task.snapshot()?.completed.probe, "已测量当前模型的网格交点");
    const doorHit = { id: "门扇", firstHit: { partName: "门扇", point: [10, 5, -3], distance: 1 } };
    const outside = { id: "到门前", firstHit: null };
    assert.deepEqual(open.result, {
        name: "原模型.glb", unit: "m", probeResults: [{ id: "门头", firstHit: null }, doorHit, outside],
    });
    floor.add(fill);
    const filled = await call("sketchup_probe_geometry", { segments });
    assert.ok(filled.ok);
    assert.deepEqual(filled.result, {
        name: "原模型.glb", unit: "m", probeResults: [
            { id: "门头", firstHit: { partName: "门头修补件", point: [10, 6.5, -3], distance: 1 } }, doorHit, outside,
        ],
    });
    const stopped = AbortSignal.abort(new Error("停止测量"));
    assert.throws(() => probeGeometry(root, names, [], stopped), /停止测量/);
});

test("修改当前模型的玻璃材质后可在同一任务自动导入修订 GLB", async () => {
    const payload = new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" }, materials: [{ name: "玻璃" }, { name: "窗框" }] }));
    const paddedLength = Math.ceil(payload.length / 4) * 4;
    const model = new ArrayBuffer(20 + paddedLength);
    const header = new DataView(model);
    [0x46546c67, 2, model.byteLength, paddedLength, 0x4e4f534a].forEach((value, index) => header.setUint32(index * 4, value, true));
    const chunk = new Uint8Array(model, 20);
    chunk.fill(0x20);
    chunk.set(payload);
    const { call, task, currentScene } = fixture({ model });
    const source = { type: "current" };
    const steps = [makeStep("inspect", "inspect_materials"), makeStep("edit", "edit_materials"), makeStep("view", "import_model")];
    assert.ok((await call("sketchup_plan", { goal: "把玻璃改透明", steps })).ok);
    const inspection = await call("sketchup_inspect_materials", { source, stepId: "inspect" });
    assert.ok(inspection.ok);
    assert.deepEqual(inspection.result, { name: "原模型.glb", materials: inspectGlbMaterials(model) });
    const invalid = await call("sketchup_edit_materials", { source, stepId: "edit", changes: [{ id: 10, opacity: 0.25 }] });
    assert.equal(invalid.ok, false);
    assert.equal(currentScene(), "原模型.glb");
    const artifactId = getArtifactId(await call("sketchup_edit_materials", { source, stepId: "edit", changes: [{ id: 0, opacity: 0.25 }] }));
    const file = task.artifact(artifactId).file;
    const materials = inspectGlbMaterials(await file.arrayBuffer());
    assert.deepEqual(materials.map(material => [material.name, material.opacity]), [["玻璃", 0.25], ["窗框", 1]]);
    assert.ok((await call("sketchup_import_model", { stepId: "view", artifactId })).ok);
    assert.equal(task.snapshot()?.done, true);
    assert.equal(currentScene(), "原模型 · 材质修订.glb");
});


test("已完成任务的家具可跨任务复用，家具已打开时从上一份建筑合并", async () => {
    const { call, task, merges, currentScene } = fixture({ previous: new ArrayBuffer(12) });
    const generate = makeStep("build", "generate_glb");
    const view = makeStep("view", "import_model");
    assert.ok((await call("sketchup_plan", { goal: "生成座面", steps: [generate, view] })).ok);
    const furniture = getArtifactId(await call("sketchup_generate_glb", { stepId: generate.id, name: "座面", parts: [part], assumptions: [] }));
    assert.ok((await call("sketchup_import_model", { stepId: view.id, artifactId: furniture })).ok);
    assert.equal(currentScene(), "座面.glb");
    assert.ok(task.describe().includes(furniture));

    const merge = makeStep("merge", "merge_models");
    assert.ok((await call("sketchup_plan", { goal: "把座面放回原建筑", steps: [merge, view] })).ok);
    const combined = getArtifactId(await call("sketchup_merge_models", {
        stepId: merge.id, base: { type: "previous" }, additions: [{ source: { type: "artifact", artifactId: furniture } }],
    }));
    assert.deepEqual(merges, [{ base: "原建筑.skp", additions: ["座面.glb"] }]);
    assert.equal((await call("sketchup_import_model", { stepId: view.id, artifactId: furniture })).ok, false);
    assert.equal(task.snapshot()?.done, false);
    assert.ok((await call("sketchup_import_model", { stepId: view.id, artifactId: combined })).ok);
    assert.equal(currentScene(), "原建筑 · 合并.glb");
    assert.equal(task.snapshot()?.done, true);
});

test("可从节点保存件、历史 SKP 和当前查看器合并，导入失败时重试同一 GLB", async () => {
    const model = new ArrayBuffer(12);
    const { call, task, bridge, merges, attempts, currentScene } = fixture({ fail: true, model, saved: model, history: model });
    const steps = [makeStep("merge", "merge_models"), makeStep("view", "import_model")];
    assert.ok((await call("sketchup_plan", { goal: "合并历史与当前模型", steps })).ok);
    const artifactId = getArtifactId(await call("sketchup_merge_models", {
        stepId: "merge", base: { type: "saved_node" }, additions: [
            { source: { type: "attachment", attachmentId: skp.id }, translationMm: [10, 20, 30] },
            { source: { type: "current" }, rotationYDeg: 90 },
        ],
    }));
    assert.deepEqual(merges, [{ base: "节点建筑.skp", additions: ["seat.skp", "原模型.glb"] }]);
    assert.equal((await call("sketchup_import_model", { stepId: "view", artifactId })).ok, false);
    assert.equal(task.snapshot()?.done, false);
    assert.equal(currentScene(), "原模型.glb");
    assert.deepEqual(task.snapshot()?.retry, { artifactId, stepId: "view" });
    assert.ok((await importArtifact(task, bridge, artifactId, "view", active)).ok);
    assert.deepEqual(attempts.map(item => item.name), ["节点建筑 · 合并.glb", "节点建筑 · 合并.glb"]);
    assert.equal(merges.length, 1);
    assert.equal(task.snapshot()?.done, true);
});

test("合并遇到失效来源或停止时保留当前场景", async () => {
    const model = new ArrayBuffer(12);
    const steps = [makeStep("merge", "merge_models"), makeStep("view", "import_model")];
    const input = { stepId: "merge", base: { type: "saved_node" }, additions: [{ source: { type: "current" } }] };
    const missing = fixture({ model });
    assert.ok((await missing.call("sketchup_plan", { goal: "合并失效文件", steps })).ok);
    assert.deepEqual(await missing.call("sketchup_merge_models", input), { ok: false, error: "无法读取「节点建筑.skp」：附件已失效" });
    assert.equal(missing.merges.length, 0);
    assert.equal(missing.currentScene(), "原模型.glb");
    const stopped = fixture({ model, saved: model, abort: new AbortController() });
    assert.ok((await stopped.call("sketchup_plan", { goal: "停止合并", steps })).ok);
    await assert.rejects(stopped.call("sketchup_merge_models", input), /停止转换/);
    assert.deepEqual(stopped.task.snapshot()?.completed, {});
    assert.deepEqual(stopped.attempts, []);
    assert.equal(stopped.currentScene(), "原模型.glb");
});


test("SketchUp 工具与原生审批交错仍按真实顺序显示，保存优先于步骤且不重复结果", async () => {
    const live: AgentPart[][] = [];
    const progress = createNodeAgentProgress(toolLabels, active, Date.now(), parts => live.push(parts));
    const { tools } = traceSketchupTools({ prompt: "建模", tools: {
        sketchup_generate_glb: { description: "生成 GLB", inputSchema: planSchema, async execute() {
            assert.equal(nodeProgress("生成中", live.at(-1)), "正在生成 GLB…");
            progress.onProgress({ type: "tool", id: "1", name: "codex_approval", status: "running" });
            assert.equal(nodeProgress("正在保存到节点", live.at(-1)), "等待审批");
            progress.onProgress({ type: "tool", id: "1", name: "codex_approval", status: "done" });
            assert.equal(nodeProgress("正在保存到节点", live.at(-1)), "正在保存到节点");
            return { ok: true, result: { meshes: 3 } };
        } },
    } }, active, progress.onTool);
    progress.onProgress({ type: "text", phase: "commentary", text: "准备生成" });
    progress.onProgress({ type: "tool", id: "g", name: "sketchup_generate_glb", status: "running" });
    await tools.sketchup_generate_glb.execute({}, active);
    assert.equal(nodeProgress("生成中", live.at(-1), "导入预览"), "导入预览");
    progress.onProgress({ type: "text", phase: "final_answer", text: "建模完成" });
    const saved = progress.finish("done", "建模完成");
    assert.deepEqual(saved.parts.map(part => part.kind === "text" ? part.text : part.call.label), ["准备生成", "生成 GLB", "权限审批"]);
    const last = live.at(-1);
    progress.onProgress({ type: "text", text: "迟到的消息" });
    assert.equal(live.at(-1), last);
});
