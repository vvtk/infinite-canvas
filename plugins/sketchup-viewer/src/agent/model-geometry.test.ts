import assert from "node:assert/strict";
import { test } from "node:test";
import { Box3, BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Texture, Vector3 } from "three";
import { editGlbOpacity, inspectGlbMaterials } from "./glb-materials";
import { buildDxfModel } from "./dxf-model";
import { buildRecipe, exportAgentGlb } from "./model-geometry";
import { mergeAgentGlb } from "./merge-models";
import { modelStats } from "./model-stats";
import { createSketchupTask } from "./task";
import { createTaskTools } from "./task-tools";
import type { AgentAttachment } from "@infinite-canvas/plugin-sdk";

import { disposeModel, loadLocalGlb } from "../viewer/local-model";

// GLTFExporter uses the browser FileReader API in both windows and workers.
class TestFileReader {
    result: ArrayBuffer | null = null;
    onloadend?: () => void;
    readAsArrayBuffer(blob: Blob) {
        void blob.arrayBuffer().then(bytes => { this.result = bytes; this.onloadend?.(); });
    }
}

const recipe = {
    name: "座椅", assumptions: ["以参考图估算颜色"], parts: [
        { id: "seat", name: "座面", shape: "box", size: [500, 50, 500], repeat: { count: 2, offset: [600, 0, 0] } },
        { id: "back", name: "透明玻璃靠背", shape: "extrude", opacity: 0.25, outline: [[0, 0], [500, 0], [500, 400], [0, 400]], depth: 30 },
        { id: "leg", name: "支腿", shape: "cylinder", radius: 25, height: 400 },
        { id: "knob", name: "球头", shape: "sphere", radius: 10 },
    ],
};

test("参数化 GLB 可重新加载并保留部件、重复和米制尺寸", async t => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
    Object.defineProperty(globalThis, "FileReader", { configurable: true, value: TestFileReader });
    t.after(() => {
        if (original) Object.defineProperty(globalThis, "FileReader", original);
        else Reflect.deleteProperty(globalThis, "FileReader");
    });
    const { bytes, stats } = await exportAgentGlb(buildRecipe(recipe));
    assert.equal(stats.meshes, 5);
    assert.ok(stats.parts.includes("座面 2"));
    const { scene, parser } = await loadLocalGlb(bytes);
    try {
        const glass = scene.getObjectByName("透明玻璃靠背");
        assert.ok(glass instanceof Mesh && glass.material instanceof MeshStandardMaterial);
        assert.equal(glass.material.transparent, true);
        assert.equal(glass.material.opacity, 0.25);
        const leg = scene.getObjectByName("支腿");
        assert.ok(leg instanceof Mesh && leg.material instanceof MeshStandardMaterial);
        assert.equal(leg.material.transparent, false);
        assert.equal(leg.material.opacity, 1);
        assert.ok(parser.json.materials.some((material: { alphaMode?: string; pbrMetallicRoughness: { baseColorFactor: number[] } }) =>
            material.alphaMode === "BLEND" && material.pbrMetallicRoughness.baseColorFactor[3] === 0.25));
        const original = inspectGlbMaterials(bytes);
        const legMaterial = original.find(material => material.usedBy.some(use => use.nodes.includes("支腿")))!;
        assert.equal(legMaterial.alphaMode, "OPAQUE");
        const edited = editGlbOpacity(bytes, [{ id: legMaterial.id, opacity: 0.3 }]);
        assert.deepEqual(inspectGlbMaterials(edited), original.map(material => material.id === legMaterial.id
            ? { ...material, opacity: 0.3, alphaMode: "BLEND" } : material));
        const binary = (glb: ArrayBuffer) => new Uint8Array(glb, 20 + new DataView(glb).getUint32(12, true));
        assert.deepEqual(binary(edited), binary(bytes));
        assert.equal(inspectGlbMaterials(bytes)[legMaterial.id].opacity, 1);
        const { scene: editedScene } = await loadLocalGlb(edited);
        try {
            const editedLeg = editedScene.getObjectByName("支腿");
            assert.ok(editedLeg instanceof Mesh && editedLeg.material instanceof MeshStandardMaterial);
            assert.equal(editedLeg.material.opacity, 0.3);
            assert.equal(editedLeg.material.transparent, true);
        } finally { disposeModel(editedScene); }
        const reloaded = modelStats(scene);
        assert.equal(reloaded.triangles, stats.triangles);
        reloaded.dimensions.forEach((size, index) => assert.ok(Math.abs(size - stats.dimensions[index]) < 1e-6));
        const signal = new AbortController().signal;
        const files = ["glb", "skp"].map(format => ({ id: format, name: `旧座椅.${format}`, storageKey: format, source: "upload", mimeType: "application/octet-stream" } satisfies AgentAttachment));
        const tools = createTaskTools({
            active: signal, task: createSketchupTask(() => {}), attachments: files, bridge: () => null,
            getSavedModel: () => null,
            readAttachment: async attachment => new Blob([attachment.id === "glb" ? bytes : new Uint8Array([1])]),
            readModel: async (file, name) => name.endsWith(".skp") ? bytes : file.arrayBuffer(),
            generate: async () => { throw new Error("统计参考模型不应生成文件"); },
        });
        for (const file of files) {
            const inspected = await tools.sketchup_inspect_model.execute({ attachmentId: file.id }, signal);
            assert.deepEqual(inspected, { ok: true, result: { name: file.name, ...reloaded } });
        }
    } finally { disposeModel(scene); }
});

test("内置材质可按关键词查找，贴图按部件表面尺寸和角度生成 UV", async () => {
    const signal = new AbortController().signal;
    const tools = createTaskTools({
        active: signal, task: createSketchupTask(() => {}), attachments: [], bridge: () => null,
        getSavedModel: () => null,
        readAttachment: async () => { throw new Error("搜索不读取附件"); },
        readModel: async () => { throw new Error("搜索不读取模型"); },
        generate: async () => { throw new Error("搜索不生成文件"); },
    });
    const found = await tools.sketchup_search_materials.execute({ query: "深色 木纹" }, signal);
    assert.deepEqual(found, { ok: true, result: { textures: [
        { id: "wood_table_001", name: "深色漆面木纹", tags: "深色 棕红 木纹 木饰面 dark wood", tileMm: [1500, 1500] },
    ] } });
    assert.equal((await tools.sketchup_search_materials.execute({ query: "不存在的贴图" }, signal)).ok, false);
    const part = { ...recipe.parts[0], size: [1000, 100, 250], repeat: undefined, texture: { id: "wood_table_001", tileMm: [250, 500], rotationDeg: 90 } };
    const input = { ...recipe, parts: [part] };
    const map = new Texture();
    const root = buildRecipe(input, new Map([["wood_table_001", map]]));
    try {
        const mesh = root.children[0];
        assert.ok(mesh instanceof Mesh && mesh.material instanceof MeshStandardMaterial);
        assert.equal(mesh.material.map, map);
        assert.equal(mesh.material.color.getHex(), 0xffffff);
        const uv = mesh.geometry.getAttribute("uv");
        // The XZ top face spans 1000 × 250 mm so rotating the image swaps the texture axes.
        const top = [8, 9, 10, 11];
        assert.ok(Math.abs(Math.min(...top.map(i => uv.getX(i))) + 1) < 1e-6);
        assert.ok(Math.abs(Math.min(...top.map(i => uv.getY(i))) + 2) < 1e-6);
        assert.throws(() => buildRecipe(input), /无法读取内置贴图/);
        assert.throws(() => buildRecipe({ ...input, parts: [{ ...part, texture: { id: "unknown" } }] }));
    } finally { disposeModel(root); }
});

test("背街外墙和重复混凝土方柱的共面重叠在导出前报错，齐平墙柱接缝可正常建模", () => {
    const wall = { id: "wall", name: "背街外墙", shape: "box", size: [6000, 3000, 200], position: [0, 1500, 0] };
    const columns = { id: "column", name: "背街混凝土方柱", shape: "box", size: [400, 2800, 400], position: [3200, 1450, -100],
        repeat: { count: 2, offset: [-2400, 0, 0] } };
    const building = { name: "建筑", assumptions: [] };
    assert.throws(() => buildRecipe({ ...building, parts: [wall, columns] }), /背街.*和.*背街.*共面重叠/);

    const adjoiningColumn = { ...columns, repeat: undefined };
    const root = buildRecipe({ ...building, parts: [wall, adjoiningColumn] });
    try {
        assert.equal(modelStats(root).meshes, 2);
    } finally {
        disposeModel(root);
    }
});

test("参数校验拒绝无效尺寸、重复 ID 和退化轮廓", () => {
    assert.throws(() => buildRecipe({ ...recipe, parts: [{ ...recipe.parts[0], size: [1, 0, 1] }] }));
    assert.throws(() => buildRecipe({ ...recipe, parts: [{ ...recipe.parts[0], opacity: 1.1 }] }));
    assert.throws(() => buildRecipe({ ...recipe, parts: [recipe.parts[0], recipe.parts[0]] }), /ID/);
    assert.throws(() => buildRecipe({ ...recipe, parts: [{ ...recipe.parts[1], outline: [[0, 0], [1, 1], [2, 2]] }] }), /面积/);
});

const dxf = (...groups: (string | number)[]) => new TextEncoder().encode([...groups, 0, "EOF"].join("\n")).buffer;

test("DXF 保留嵌套图块基点、旋转、比例和阵列，并报告跳过的实体", () => {
    const bytes = dxf(
        0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC",
        0, "SECTION", 2, "BLOCKS",
        0, "BLOCK", 2, "INNER", 10, 10, 20, 0, 30, 0,
        0, "LINE", 10, 10, 20, 0, 11, 110, 21, 0, 0, "ENDBLK",
        0, "BLOCK", 2, "OUTER", 10, 0, 20, 0, 30, 0,
        0, "INSERT", 2, "INNER", 10, 0, 20, 0, 41, 2, 50, 90, 0, "ENDBLK", 0, "ENDSEC",
        0, "SECTION", 2, "ENTITIES",
        0, "INSERT", 2, "OUTER", 10, 0, 20, 0, 70, 2, 44, 300,
        0, "HATCH", 8, "0", 0, "ENDSEC",
    );
    const { root, planar, skipped, assumptions } = buildDxfModel(bytes);
    try {
        assert.equal(planar, true);
        assert.deepEqual(skipped, { HATCH: 1 });
        assert.deepEqual(assumptions, []);
        const stats = modelStats(root);
        assert.equal(stats.lineSegments, 2);
        assert.ok(Math.abs(stats.dimensions[0] - 0.3) < 1e-6);
        assert.ok(Math.abs(stats.dimensions[2] - 0.2) < 1e-6);
    } finally { disposeModel(root); }
});

test("DXF 弧线和三维面保留空间坐标", () => {
    const { root, planar, assumptions } = buildDxfModel(dxf(0, "SECTION", 2, "ENTITIES",
        0, "CIRCLE", 10, 0, 20, 0, 40, 10,
        0, "ARC", 10, 0, 20, 0, 40, 10, 50, 350, 51, 10,
        0, "LWPOLYLINE", 90, 2, 70, 0, 10, 0, 20, 0, 42, 1, 10, 20, 20, 0,
        0, "3DFACE", 10, 0, 20, 0, 30, 0, 11, 0, 21, 10, 31, 5, 12, 0, 22, 0, 32, 10, 13, 0, 23, 0, 33, 10,
        0, "ENDSEC"));
    try {
        const stats = modelStats(root);
        assert.equal(stats.triangles, 1);
        assert.ok(stats.lineSegments > 100);
        assert.equal(stats.dimensions[1], 0.01);
        assert.equal(planar, false);
        assert.match(assumptions[0], /毫米/);
    } finally { disposeModel(root); }
});

test("缺少 SEQEND 的旧式 DXF 多段线会报错", () => {
    const bytes = dxf(0, "SECTION", 2, "ENTITIES", 0, "POLYLINE", 70, 0, 0, "VERTEX", 10, 0, 20, 0, 0, "ENDSEC");
    assert.throws(() => buildDxfModel(bytes), /SEQEND/);
});


test("合并 GLB 回载后保留建筑坐标、家具摆放、层级和透明玻璃实例", async t => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
    Object.defineProperty(globalThis, "FileReader", { configurable: true, value: TestFileReader });
    t.after(() => {
        if (original) Object.defineProperty(globalThis, "FileReader", original);
        else Reflect.deleteProperty(globalThis, "FileReader");
    });

    const building = new Group();
    const floor = new Mesh(new BoxGeometry(3, 0.2, 2), new MeshStandardMaterial());
    floor.name = "原建筑地板";
    floor.position.set(2, 0.1, 0);
    const windows = new InstancedMesh(new BoxGeometry(0.5, 1, 0.04), new MeshStandardMaterial({ transparent: true, opacity: 0.25 }), 2);
    windows.name = "玻璃窗";
    windows.setMatrixAt(0, new Matrix4().makeTranslation(1, 1, 1));
    windows.setMatrixAt(1, new Matrix4().makeTranslation(2, 1, 1));
    building.add(floor, windows);
    const base = await exportAgentGlb(building);
    const chair = new Mesh(new BoxGeometry(0.5, 0.2, 1), new MeshStandardMaterial());
    chair.name = "座椅";
    chair.position.set(1, 0.1, 0);
    const furniture = await exportAgentGlb(new Group().add(chair));

    const merged = await mergeAgentGlb({ name: "原建筑.skp", bytes: base.bytes }, [{
        name: "家具.glb", bytes: furniture.bytes, translationMm: [4000, 0, 2000], rotationYDeg: 90,
    }]);
    const { scene } = await loadLocalGlb(merged.bytes);
    try {
        assert.equal(merged.stats.meshes, 4);
        assert.equal(modelStats(scene).triangles, merged.stats.triangles);
        const baseGroup = scene.getObjectByName("原建筑skp");
        const reloadedFloor = scene.getObjectByName("原建筑地板");
        const reloadedChair = scene.getObjectByName("座椅");
        const reloadedWindows = scene.getObjectByName("玻璃窗");
        assert.ok(baseGroup && reloadedFloor && reloadedChair);
        assert.equal(baseGroup.getObjectByName("原建筑地板"), reloadedFloor);
        assert.deepEqual(reloadedFloor.getWorldPosition(new Vector3()).toArray(), [2, 0.1, 0]);
        const chairBounds = new Box3().setFromObject(reloadedChair);
        assert.ok(chairBounds.getCenter(new Vector3()).distanceTo(new Vector3(4, 0.1, 1)) < 1e-6);
        assert.ok(chairBounds.getSize(new Vector3()).distanceTo(new Vector3(1, 0.2, 0.5)) < 1e-6);
        assert.ok(reloadedWindows instanceof InstancedMesh && reloadedWindows.material instanceof MeshStandardMaterial);
        assert.equal(reloadedWindows.count, 2);
        assert.equal(reloadedWindows.material.transparent, true);
        assert.equal(reloadedWindows.material.opacity, 0.25);
        assert.equal(inspectGlbMaterials(base.bytes).find(material => material.alphaMode === "BLEND")?.opacity, 0.25);
    } finally { disposeModel(scene); }
    await assert.rejects(mergeAgentGlb({ name: "损坏建筑.glb", bytes: new ArrayBuffer(12) }, []), /无法合并「损坏建筑\.glb」/);
});
