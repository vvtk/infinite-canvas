import assert from "node:assert/strict";
import { test } from "node:test";
import { GeometryMismatch, protectSources, verifyGeometry, type EntityRef, type Geometry, type GeometryCheck, type GeometryEntity } from "../src/agent/geometry";

const ref = (handle: string): EntityRef => ({ handle });
const line = (handle: string, x: number, y: number, x2: number, y2: number): GeometryEntity => ({
    handle, layer: "0", type: "LINE", points: [[x, y, 0], [x2, y2, 0]],
});
const vertical = (handle: string, x: number, y = 0) => line(handle, x, y, x, y + 3);
const geometry: Geometry = {
    mmPerUnit: 1000,
    entities: [vertical("A", 0), vertical("B", 6), vertical("C", 1), vertical("D", 1.9),
        vertical("E", 20, 10), vertical("F", 14, 10), vertical("10", 19, 10), vertical("11", 18.1, 10),
        line("12", 0, 1, 6, 1), vertical("13", 3), vertical("14", 3.24),
        vertical("15", 17, 10), vertical("16", 16.76, 10),
        line("17", 14, 10, 20, 10), line("18", 18.1, 12.1, 19, 12.1),
        line("19", 0, 20, 6, 20), line("20", 1, 22.1, 1.9, 22.1)],
};
const alignment = { planAxes: [ref("A"), ref("B")], viewAxes: [ref("E"), ref("F")] } as const;
const opening = { kind: "elevationOpening", object: "入口门", ...alignment,
    planAxes: [...alignment.planAxes], viewAxes: [...alignment.viewAxes],
    planEdges: [ref("C"), ref("D")], viewEdges: [ref("10"), ref("11")],
} satisfies GeometryCheck;
const section = { ...opening, kind: "sectionSpan", object: "A-A 墙体", cut: ref("12"),
    planEdges: [ref("13"), ref("14")], viewEdges: [ref("15"), ref("16")],
} satisfies GeometryCheck;
const change = (handle: string, entity: GeometryEntity) => ({
    ...geometry, entities: geometry.entities.map(item => item.handle === handle ? entity : item),
});

test("视图平铺、反向投影与米转毫米，洞口差值和容差边界由几何计算", () => {
    assert.deepEqual(verifyGeometry(geometry, opening).map(item => Math.round(item.actualMm)), [6000, 900, 1000, 1900]);
    assert.doesNotThrow(() => verifyGeometry(change("11", vertical("11", 18.1001, 10)), opening));
    assert.throws(() => verifyGeometry(change("11", vertical("11", 18.10011, 10)), opening), GeometryMismatch);
    assert.throws(() => verifyGeometry(change("11", vertical("11", 18.15, 10)), opening), (error: unknown) => {
        assert.ok(error instanceof GeometryMismatch);
        assert.deepEqual([error.measurement.expectedMm, error.measurement.actualMm, error.measurement.differenceMm].map(Math.round), [900, 850, 50]);
        assert.ok(error.measurement.handles.includes("11"));
        return true;
    });
    assert.throws(() => verifyGeometry(change("10", vertical("10", 18.95, 10)), opening), /洞口净宽/);
    const shifted = change("10", vertical("10", 18.95, 10));
    shifted.entities = shifted.entities.map(entity => entity.handle === "11" ? vertical("11", 18.05, 10) : entity);
    assert.throws(() => verifyGeometry(shifted, opening), /起边位置/);
});

test("剖切线须穿过墙边，跨图标高读取实际高差并拒绝缺失依据", () => {
    assert.equal(Math.round(verifyGeometry(geometry, section)[1].actualMm), 240);
    assert.throws(() => verifyGeometry(change("16", vertical("16", 16.8, 10)), section), /断面宽度.*240 mm.*200 mm/);
    assert.throws(() => verifyGeometry(change("12", line("12", 0, 4, 6, 4)), section), /未与定位边/);
    const source = { levelLine: ref("19"), edge: ref("20"), datumMm: 0 };
    const target = { levelLine: ref("17"), edge: ref("18"), datumMm: 0 };
    const check = { kind: "sameLevel", object: "门洞顶", source, target } as const;
    assert.equal(Math.round(verifyGeometry(geometry, check)[0].actualMm), 2100);
    assert.throws(() => verifyGeometry(geometry, { ...check, target: { ...target, levelLine: ref("FF") } }), /FF.*匹配 0/);
    assert.throws(() => verifyGeometry({ ...geometry, mmPerUnit: null }, section), /DXF 单位/);
});

test("已锁定的平面定位实体、手工覆盖标注和不可测量边界可识别", () => {
    const refs = [ref("A"), ref("C")];
    const locked = protectSources(geometry, refs);
    assert.throws(() => protectSources(change("C", vertical("C", 1.05)), refs, locked), /改变了已锁定/);
    const dimension: GeometryEntity = { handle: "DD", type: "DIMENSION", layer: "DIM", measurement: 0.9, text: "<>" };
    const check = { kind: "dimension", object: "门宽标注", entity: ref("DD"), expectedMm: 900 } as const;
    assert.equal(verifyGeometry({ ...geometry, entities: [dimension] }, check)[0].actualMm, 900);
    assert.throws(() => verifyGeometry({ ...geometry, entities: [{ ...dimension, text: "900" }] }, check), /手工覆盖/);
    assert.throws(() => verifyGeometry(change("C", { ...vertical("C", 1), type: "LWPOLYLINE", curved: true }), opening), /二维直线段/);
});
