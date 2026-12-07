import assert from "node:assert/strict";
import { test } from "node:test";
import { dxfLines, parseDxf, readDxf, readDxfText, summarizeDxf } from "../src/agent/dxf";

const drawing = [
    "0", "SECTION", "2", "TABLES", "0", "TABLE", "2", "LAYER", "70", "2",
    "0", "LAYER", "2", "A-WALL", "70", "0", "62", "7", "6", "CONTINUOUS",
    "0", "LAYER", "2", "A-DOOR", "70", "0", "62", "7", "6", "CONTINUOUS",
    "0", "ENDTAB", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES",
    "0", "LINE", "8", "A-WALL", "10", "0", "20", "0", "11", "100", "21", "0",
    "0", "CIRCLE", "8", "A-DOOR", "10", "50", "20", "20", "40", "5",
    "0", "ENDSEC", "0", "EOF", "",
].join("\r\n");

test("SketchUp Agent DXF 摘要包含图层、实体统计和原始行数", () => {
    const summary = summarizeDxf(drawing);
    assert.equal(summary.lineCount, dxfLines(drawing).length);
    assert.equal(summary.entityCount, 2);
    assert.deepEqual(summary.layers, ["A-DOOR", "A-WALL"]);
    assert.deepEqual(summary.entityTypes, { CIRCLE: 1, LINE: 1 });
});

test("SketchUp Agent DXF 支持行范围和关键词读取", () => {
    assert.deepEqual(readDxf(drawing, { start: 1, end: 4 }), [
        { line: 1, text: "0" }, { line: 2, text: "SECTION" }, { line: 3, text: "2" }, { line: 4, text: "TABLES" },
    ]);
    assert.deepEqual(readDxf(drawing, { start: 6 }), [{ line: 6, text: "TABLE" }]);
    assert.deepEqual(readDxf(drawing, { match: "A-DOOR" }), [
        { line: 24, text: "A-DOOR" }, { line: 54, text: "A-DOOR" },
    ]);
    assert.throws(() => readDxf(drawing, { start: 0, end: 2 }), /起止行/);
    assert.throws(() => readDxf(drawing, { start: 2, end: dxfLines(drawing).length + 1 }), /起止行/);
});

test("SketchUp Agent DXF 拒绝空文件、截断文件、二进制和非 UTF-8 内容", () => {
    assert.throws(() => parseDxf(""), /EOF/);
    assert.throws(() => parseDxf(drawing.replace("EOF", "")), /EOF/);
    assert.equal(readDxfText(Uint8Array.from([0]).buffer), null);
    assert.equal(readDxfText(Uint8Array.from([0xff, 0xfe]).buffer), null);
    assert.equal(readDxfText(new TextEncoder().encode(drawing).buffer), drawing);
});
