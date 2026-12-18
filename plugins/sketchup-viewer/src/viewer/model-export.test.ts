import { stageImport, takeModelImport } from "../nodes/model-import";
import assert from "node:assert/strict";
import test from "node:test";
import { buildScene, parseSkp } from "openskp";
import { Box3, BufferGeometry, Float32BufferAttribute, InstancedMesh, Matrix4, MeshStandardMaterial, Vector3 } from "three";
import { modelDownload, modelFormats } from "./model-format";
import { prepareSketchUp } from "./sketchup-export";
import { writeSketchUp } from "./write-sketchup";

test("下载模型只有 SKP 和 GLB，同格式保留原名，跨格式只替换扩展名", () => {
    assert.deepEqual(modelFormats, ["skp", "glb"]);
    assert.deepEqual(modelDownload("楼层.v2.SKP", "skp"), { name: "楼层.v2.SKP", original: true });
    assert.deepEqual(modelDownload("楼层.v2.SKP", "glb"), { name: "楼层.v2.glb", original: false });
    assert.deepEqual(modelDownload("屋顶.GLB", "glb"), { name: "屋顶.GLB", original: true });
    assert.deepEqual(modelDownload("屋顶.GLB", "skp"), { name: "屋顶.skp", original: false });
});

test("GLB 转 SKP 保留世界坐标、尺寸和实例位置", async () => {
    const geometry = new BufferGeometry().setAttribute("position", new Float32BufferAttribute([0, 0, 0, 2, 0, 0, 0, 3, 1], 3));
    const original = new MeshStandardMaterial({ color: 0xb24422 });
    const mesh = new InstancedMesh(geometry, new MeshStandardMaterial(), 2);
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(1, 2, 3));
    mesh.setMatrixAt(1, new Matrix4().makeScale(-1, 1, 1).setPosition(9, 2, 3));
    mesh.position.set(0, 3, 0);
    mesh.updateMatrixWorld();
    const expected = new Box3().setFromObject(mesh);
    const prepared = await prepareSketchUp(new Map([[mesh, original]]), {} as Document, new AbortController().signal);
    assert.deepEqual(prepared.materials[0].color, [178, 68, 34]);
    assert.deepEqual(prepared.parts.map(part => part.mirrored), [false, true]);
    const bytes = new Uint8Array(await writeSketchUp(prepared)).buffer;
    const bounds = buildScene(bytes).bounds!;
    assert.ok(new Vector3(...bounds.min).distanceTo(expected.min) < 1e-5);
    assert.ok(new Vector3(...bounds.max).distanceTo(expected.max) < 1e-5);
    assert.equal(parseSkp(bytes).root.faces.length, 2);
});

test("GLB 转 SKP 写入底色贴图、UV，且退化面不阻止导出", async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO/aZIoAAAAASUVORK5CYII=";
    const texture = new Blob([Uint8Array.from(atob(png), char => char.charCodeAt(0))], { type: "image/png" });
    const material = { name: "Brick", color: [255, 128, 64] as [number, number, number], opacity: 1, texture };
    const part = {
        positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0.5, 0, 0]),
        indices: new Uint32Array([0, 1, 2, 0, 3, 1]),
        uv: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0]),
        material: 0,
        doubleSided: false,
        mirrored: false,
    };
    const result = await writeSketchUp({ materials: [material], parts: [part] });
    const scene = buildScene(new Uint8Array(result).buffer);
    assert.equal(scene.textures.length, 1);
    const [triangle] = scene.surfacePrimitives!;
    assert.equal(triangle.indices.length, 3);
    assert.deepEqual(Array.from(triangle.uvs).map(value => Math.round(value * 1e6) / 1e6 + 0), [0, 0, 1, 0, 0, 1]);
    await assert.rejects(writeSketchUp({ materials: [material], parts: [{ ...part, indices: new Uint32Array([0, 3, 1]) }] }), /没有可转换/);
});

test("交付的 GLB 只供目标画布的新节点读取一次，退出后清理", () => {
    const controller = new AbortController();
    const file = new File(["v1"], "原件.glb");
    const take = (projectId: string) => takeModelImport({ scope: { projectId }, node: { id: "new" } } as Parameters<typeof takeModelImport>[0]);
    stageImport("a", "new", file, controller.signal);
    assert.equal(take("b"), undefined);
    assert.equal(take("a"), file);
    assert.equal(take("a"), undefined);
    stageImport("a", "new", file, controller.signal);
    controller.abort();
    assert.equal(take("a"), undefined);
});
