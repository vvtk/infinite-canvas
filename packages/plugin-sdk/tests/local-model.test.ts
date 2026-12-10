import assert from "node:assert/strict";
import { test } from "node:test";
import { BoxGeometry, Group, InstancedMesh, Matrix4, MeshBasicMaterial } from "three";
import { projectModelEdges, type ModelProjectionBounds } from "../src/local-model";

const signal = new AbortController().signal;

function instancedModel() {
    const root = new Group();
    const parent = new Group();
    root.position.x = 10;
    parent.position.y = 2;
    const mesh = new InstancedMesh(new BoxGeometry(4, 2, 2), new MeshBasicMaterial(), 2);
    mesh.setMatrixAt(0, new Matrix4().makeTranslation(1, 0, 0));
    mesh.setMatrixAt(1, new Matrix4().makeTranslation(20, 0, 0));
    root.add(parent);
    parent.add(mesh);
    return root;
}

const bounds: ModelProjectionBounds = { min: [10, 1, -1], max: [12, 3, 1] };
const key = (line: number[][]) => line.map(point => point.join(",")).sort().join("/");

test("GLB 投影在世界坐标中裁剪跨越边界的实例边线，并合并重合线", async () => {
    const lines = await projectModelEdges(instancedModel(), "front", signal, undefined, bounds);
    assert.deepEqual(lines.map(key).sort(), ["10000,1000/12000,1000", "10000,3000/12000,3000"]);
});

test("GLB 斜视从裁剪后的世界坐标投影，范围反转或无边线时报告原因", async () => {
    const root = instancedModel();
    const view = { azimuthDeg: 45, elevationDeg: 30 };
    const lines = await projectModelEdges(root, view, signal, undefined, bounds);
    assert.equal(lines.length, 4);
    const projectedCorner = [6363.961, -3023.062];
    assert.ok(lines.some(line => line.some(point => point.join(",") === projectedCorner.join(","))));
    await assert.rejects(projectModelEdges(root, view, signal, undefined, { min: bounds.max, max: bounds.min }), /空间范围无效/);
    await assert.rejects(projectModelEdges(root, view, signal, undefined, { min: [0, 0, 0], max: [1, 1, 1] }), /指定空间范围.*没有可投影/);
});
