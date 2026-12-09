import { decodeDxfText } from "@infinite-canvas/plugin-sdk";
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

test("SketchUp Agent DXF 识别 UTF-8、BOM 和 GB18030 编码", () => {
    const utf8 = readDxfText(new TextEncoder().encode(drawing).buffer);
    assert.deepEqual(utf8, { text: drawing, encoding: "UTF-8" });
    const bom = readDxfText(new TextEncoder().encode(`\uFEFF${drawing}`).buffer);
    assert.equal(bom?.encoding, "UTF-8");
    assert.ok(bom?.text.startsWith("0\r\n"));
    const prefix = new TextEncoder().encode("0\r\n999\r\n");
    const suffix = new TextEncoder().encode("\r\n0\r\nEOF\r\n");
    const gb18030 = new Uint8Array(prefix.length + 2 + suffix.length);
    gb18030.set(prefix);
    gb18030.set([0xd6, 0xd0], prefix.length);
    gb18030.set(suffix, prefix.length + 2);
    const decoded = readDxfText(gb18030.buffer);
    assert.deepEqual(decoded, { text: "0\r\n999\r\n中\r\n0\r\nEOF\r\n", encoding: "GB18030" });
});

test("SketchUp Agent DXF 区分空文件、二进制和无法解码的内容", () => {
    assert.deepEqual(decodeDxfText(new ArrayBuffer(0)), { error: "DXF 文件为空。" });
    assert.deepEqual(decodeDxfText(Uint8Array.from([0]).buffer), { error: "DXF 文件包含 NUL 字节，疑似二进制文件。" });
    assert.deepEqual(decodeDxfText(Uint8Array.from([0xff]).buffer), { error: "DXF 文件不是有效的 UTF-8 或 GB18030 文本。" });
    assert.equal(readDxfText(new TextEncoder().encode("   ").buffer), null);
});

test("SketchUp Agent DXF 区分截断、组码错误和 EOF 错误", () => {
    assert.throws(() => parseDxf(drawing.replace("EOF", "")), /EOF/);
    assert.throws(() => parseDxf("0\nSECTION\n2\nENTITIES\nnot-a-code\nLINE\n0\nEOF"), /组码无效/);
    assert.throws(() => parseDxf("0\nSECTION\n2\nENTITIES\n0\nLINE"), /EOF/);
});

test("结构解析失败时仍能读取 DXF 原始行和关键词", () => {
    const malformed = "0\nSECTION\n2\nENTITIES\nBROKEN\nLINE\n0\nEOF";
    assert.throws(() => summarizeDxf(malformed), /组码无效/);
    assert.deepEqual(readDxf(malformed, { match: "BROKEN" }), [{ line: 5, text: "BROKEN" }]);
    assert.deepEqual(readDxf(malformed, { start: 1, end: 2 }), [{ line: 1, text: "0" }, { line: 2, text: "SECTION" }]);
});
