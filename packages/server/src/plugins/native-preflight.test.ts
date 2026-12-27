import assert from "node:assert/strict";
import test from "node:test";
import { prepareDesktopNativeBridges } from "../native-preflight.js";

test("桌面原生 MCP 预装逐项执行，单项失败不阻止另一项", async () => {
    const calls: string[] = [];
    const reports: string[] = [];
    const ready = await prepareDesktopNativeBridges(new AbortController().signal, {
        cad: async () => { calls.push("cad"); },
        sketchup: async () => { calls.push("sketchup"); throw new Error("download failed"); },
    }, {
        cad: step => reports.push("cad:" + step.status),
        sketchup: step => reports.push("sketchup:" + step.status),
    });

    assert.equal(ready, false);
    assert.deepEqual(calls, ["cad", "sketchup"]);
    assert.deepEqual(reports, ["cad:checking", "cad:completed", "sketchup:checking", "sketchup:failed"]);
});

test("预装失败只向工作台发送安全原因，退出取消不作为安装失败", async () => {
    const { runtimeFailed } = await import("./progress.js");
    const failure = runtimeFailed(new Error("HTTP 503 https://private.invalid/?key=secret"), false);
    assert.match(failure.error!, /HTTP 503/);
    assert.doesNotMatch(JSON.stringify(failure), /private|secret/);
    assert.equal(runtimeFailed(new Error("cancelled"), true).status, "cancelled");
});
