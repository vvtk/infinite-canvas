import assert from "node:assert/strict";
import { test } from "node:test";
import { limitModelVideoSeconds, readVideoScriptMaxSeconds } from "../src/video-duration.ts";

test("首行时长声明保持旧版规则，拒绝越界和非首行声明", () => {
    assert.equal(readVideoScriptMaxSeconds("\n // @videoMaxSeconds 10\r\nasync function main() {}"), 10);
    for (const source of ["// @videoMaxSeconds 3", "// @videoMaxSeconds 31", "// @videoMaxSeconds 10.5", "// header\n// @videoMaxSeconds 10"]) assert.equal(readVideoScriptMaxSeconds(source), undefined);
});
test("按调用源码限制请求秒数，无声明时保留原值", () => {
    const source = "// @videoMaxSeconds 10";
    assert.equal(limitModelVideoSeconds("30", source), "10");
    assert.equal(limitModelVideoSeconds("7.9", source), "7");
    assert.equal(limitModelVideoSeconds("1", source), "4");
    assert.equal(limitModelVideoSeconds("", source), "6");
    assert.equal(limitModelVideoSeconds("30", ""), "30");
});
