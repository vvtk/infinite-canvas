import assert from "node:assert/strict";
import { test } from "node:test";
import { dxfLines, encodeDxf, parseDxf, patchDxf, readDxfText, verifyLayerRename } from "../src/agent/dxf";

const drawing = ["0", "SECTION", "2", "TABLES", "0", "TABLE", "2", "LAYER", "70", "1", "0", "LAYER", "2", "A-WALL", "70", "0", "62", "7", "6", "CONTINUOUS", "0", "ENDTAB", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES", "0", "LINE", "8", "A-WALL", "10", "0", "20", "0", "11", "100", "21", "0", "0", "ENDSEC", "0", "EOF", ""].join("\r\n");

test("DXF 补丁精确按原始行匹配并保留其余字节", () => {
    const source = "\uFEFF" + drawing;
    const hunks = dxfLines(source).flatMap((before, index) => before === "A-WALL\r\n" ? [{ line: index + 1, before, after: "WALL\r\n" }] : []);
    const candidate = patchDxf(source, hunks);
    assert.equal(candidate, source.replaceAll("A-WALL", "WALL"));
    assert.equal(readDxfText(encodeDxf(candidate)), candidate);
    assert.equal(parseDxf(candidate).entities?.[0].layer, "WALL");
    assert.doesNotThrow(() => verifyLayerRename(source, candidate, { from: "A-WALL", to: "WALL" }));
    assert.throws(() => patchDxf(source, [hunks[0], hunks[0]]), /重叠或原文不匹配/);
    assert.throws(() => patchDxf(source, [{ ...hunks[0], line: 1 }]), /原文不匹配/);
    assert.throws(() => verifyLayerRename(source, candidate.replace("100", "200"), { from: "A-WALL", to: "WALL" }), /图层更名以外/);
    assert.throws(() => verifyLayerRename(source, source.replace("A-WALL", "WALL"), { from: "A-WALL", to: "WALL" }), /仍未更新/);
});

test("DXF 校验拒绝文件截断和无效段落，二进制及非 UTF-8 走只读", () => {
    assert.throws(() => parseDxf(drawing.replace("EOF", "")), /EOF/);
    assert.throws(() => parseDxf(drawing.replace("ENDSEC", "SECTION")), /边界无效/);
    assert.equal(readDxfText(Uint8Array.from([0]).buffer), null);
    assert.equal(readDxfText(Uint8Array.from([0xff]).buffer), null);
});
