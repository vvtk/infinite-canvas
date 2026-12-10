import assert from "node:assert/strict";
import { test } from "node:test";
import { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial } from "three";
import { clipModelEdges, extractModelEdges, projectExtractedEdges, projectModelEdges, sectionModelWithFurniture, type ModelProjectionBounds, type ModelProjectionView } from "../src/local-model";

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


test("一次提取世界坐标边线，裁剪和多视角投影与直出一致", async () => {
    const root = instancedModel();
    const edges = await extractModelEdges(root, signal);
    assert.equal(edges.lineSegments, 24);
    assert.deepEqual(edges.boundsM, { min: [9, 1, -1], max: [32, 3, 1] });
    const clipped = await clipModelEdges(edges, bounds, signal);
    assert.deepEqual(clipped.boundsM, bounds);
    assert.equal(clipped.lineSegments, 4);
    const views: ModelProjectionView[] = ["front", "back", "left", "right", "top", { azimuthDeg: 45, elevationDeg: 30 }];
    for (const view of views) {
        assert.deepEqual(await projectExtractedEdges(edges, view, signal), await projectModelEdges(root, view, signal));
        if (view === "left" || view === "right") {
            await assert.rejects(projectExtractedEdges(clipped, view, signal), /没有可投影/);
        } else {
            assert.deepEqual(await projectExtractedEdges(clipped, view, signal), await projectModelEdges(root, view, signal, undefined, bounds));
        }
    }
    assert.equal(edges.lineSegments, 24);
    await assert.rejects(clipModelEdges(edges, { min: bounds.max, max: bounds.min }, signal), /空间范围无效/);
    await assert.rejects(clipModelEdges(edges, { min: [0, 0, 0], max: [1, 1, 1] }, signal), /没有可用的边线/);
    const stopped = AbortSignal.abort(new Error("已停止"));
    await assert.rejects(extractModelEdges(root, stopped), /已停止/);
    await assert.rejects(clipModelEdges(edges, bounds, stopped), /已停止/);
    await assert.rejects(projectExtractedEdges(edges, "front", stopped), /已停止/);
});

test("家具按实例底部与实际楼板重叠归层，低桌与高柜线条单独叠加", async () => {
    const root = new Group();
    const material = new MeshBasicMaterial();
    const addBox = (size: [number, number, number], position: [number, number, number]) => {
        const mesh = new Mesh(new BoxGeometry(...size), material);
        mesh.position.set(...position);
        root.add(mesh);
        return mesh;
    };
    addBox([10, 1, 10], [0, -0.5, 0]);
    addBox([10, 1, 10], [0, 3.5, 0]);
    addBox([0.3, 7, 7], [-4, 3.5, 0]);
    const table = new InstancedMesh(new BoxGeometry(1, 0.8, 1), material, 3);
    table.setMatrixAt(0, new Matrix4().makeTranslation(-1, 0.4, 0));
    table.setMatrixAt(1, new Matrix4().makeTranslation(2, 4.4, 0));
    table.setMatrixAt(2, new Matrix4().makeTranslation(20, 4.4, 0));
    root.add(table);
    const cabinet = addBox([1, 2, 1], [0, 1, 2]);
    const parts = new Map<Mesh, string>([[table, "桌子"], [cabinet, "高柜"]]);
    const cuts = [{ elevationM: 1.2, floorElevationM: 0 }, { elevationM: 5.2, floorElevationM: 4 }];
    const result = await sectionModelWithFurniture(root, cuts, [0, 4], parts, signal);
    assert.deepEqual(result.overlays.map(overlay => overlay.itemCount), [2, 1]);
    assert.deepEqual(result.unassignedParts, ["桌子"]);
    assert.ok(result.sections.flat(2).every(([x]) => x < -3000));
    const first = result.overlays[0].segments.flat();
    assert.ok(first.some(([x]) => x === -1500));
    assert.ok(first.some(([, y]) => y === -2500));
    assert.ok(result.overlays[1].segments.flat().every(([x]) => x >= 1500 && x <= 2500));
    const partial = await sectionModelWithFurniture(root, cuts.slice(0, 1), [0, 4], parts, signal);
    assert.deepEqual(partial.overlays, result.overlays.slice(0, 1));
});
