import assert from "node:assert/strict";
import { test } from "node:test";
import { createSketchupTask, planSchema } from "./task";
import { inspectGlbMaterials } from "./glb-materials";
import { createTaskTools, importArtifact } from "./task-tools";
import type { AgentAttachment } from "./history";
import type { ViewerBridge } from "./viewer-bridge";

const active = new AbortController().signal;
const makeStep = (id: string, operation: ReturnType<typeof planSchema.parse>["steps"][number]["operation"]) => ({ id, operation, title: id, expected: `${id} 产出` });
const part = { id: "seat", name: "座面", shape: "box", size: [500, 50, 500] };
const dxf: AgentAttachment = { id: "upload:history", name: "cinema-seat-row.dxf", mimeType: "application/dxf", source: "upload", storageKey: "history" };
const skp: AgentAttachment = { ...dxf, id: "upload:reference", name: "seat.skp", storageKey: "reference" };

function fixture(options: { fail?: boolean; abort?: AbortController; model?: ArrayBuffer } = {}) {
    const task = createSketchupTask(() => {});
    const attempts: { name: string; preset?: "top" }[] = [];
    const bytes = new ArrayBuffer(12);
    const generated: string[][] = [];
    let scene = "原模型.glb";
    const bridge = {
        async readCurrentGlb(signal) {
            signal.throwIfAborted();
            assert.ok(options.model);
            return { name: scene, bytes: options.model };
        },
        async importModel(file, signal, preset) {
            signal.throwIfAborted();
            attempts.push({ name: file.name, preset });
            if (options.fail && attempts.length === 1) throw new Error("导入失败");
            scene = file.name;
            return {
                model: { name: scene, mimeType: file.type, pending: true },
                view: {
                    camera: { projection: "orthographic", position: [0, 1, 0], target: [0, 0, 0], height: 1, zoom: 1 },
                    display: { background: true, materials: true, shadows: false, wireframe: false, section: null },
                    selection: null, tool: "orbit",
                },
            };
        },
    } satisfies Pick<ViewerBridge, "importModel" | "readCurrentGlb"> as ViewerBridge;
    const tools = createTaskTools({
        task, active: options.abort?.signal ?? active, bridge: () => bridge, attachments: [dxf, skp],
        readAttachment: async reference => { assert.equal(reference.storageKey, dxf.storageKey); return new Blob([bytes]); },
        readModel: async () => { throw new Error("未提供参考模型"); },
        generate: async (request, signal) => {
            if (options.abort) {
                options.abort.abort(new Error("停止转换"));
                signal.throwIfAborted();
            }
            const ids = request.format === "agent-model" ? request.recipe.parts.map(({ id }) => id) : [];
            generated.push(ids);
            return { bytes, stats: { unit: "m", dimensions: [0.5, 0, 0.5], meshes: 0, lineSegments: 1, parts: [], triangles: 0 }, assumptions: [], planar: request.format === "agent-dxf" };
        },
    });
    async function call(name: keyof typeof tools, input: unknown) {
        const definition = tools[name];
        return definition.execute(definition.inputSchema.parse(input), active);
    }
    return { task, bridge, attempts, generated, call, currentScene: () => scene };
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
