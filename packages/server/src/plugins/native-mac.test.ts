import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { CadClient } from "../autocad/client.js";
import { nativeFailure } from "../native-operation.js";
import { parseLine } from "../server/feedback-diagnostics.js";
import { waitForSketchupEndpoint } from "../sketchup/desktop.js";
import { openMacModel } from "../sketchup/client.js";
import { SketchupError } from "../sketchup/install.js";

const request = { operationId: crypto.randomUUID(), pid: 42, blank: false };
const signal = new AbortController().signal;

test("SketchUp 扩展等待 5 秒提示一次，快连和取消不提示", async t => {
    const root = await mkdtemp(join(tmpdir(), "sketchup-endpoint-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const endpoint = join(root, `instance-${process.pid}.json`);
    const progress: string[] = [];
    const wait = (stop = signal) => waitForSketchupEndpoint(root, process.pid, 0, stop, stop, text => progress.push(text));
    await writeFile(endpoint, "{}");
    await wait();
    await rm(endpoint);
    await assert.rejects(wait(AbortSignal.abort()), { name: "AbortError" });
    assert.deepEqual(progress, []);
    let now = 0;
    t.mock.method(performance, "now", () => now);
    const pending = wait();
    now = 4999;
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual(progress, []);
    now = 5000;
    await new Promise(resolve => setTimeout(resolve, 550));
    await writeFile(endpoint, "{}");
    await pending;
    assert.equal(progress.length, 1);
    assert.match(progress[0], /模型窗口.*扩展管理器/);
});

test("SketchUp 连接超时仅接受同进程的新启动诊断，不用诊断替代握手", async t => {
    const root = await mkdtemp(join(tmpdir(), "sketchup-startup-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, `startup-${process.pid}.json`);
    const expired = (started = 0) => waitForSketchupEndpoint(root, process.pid, started, AbortSignal.abort(), signal, () => {});
    const row = { pid: process.pid, step: "extension_listen", startupError: "system", secret: "private" };
    await writeFile(file, JSON.stringify(row));
    await assert.rejects(expired(), { code: "extension", message: /初始化失败/, diagnostic: { step: row.step, startupError: "system" } });
    await assert.rejects(expired(Infinity), /未检测到/);
    await assert.rejects(expired(Number.MAX_SAFE_INTEGER), /未检测到/);
    for (const extra of [{ pid: process.pid + 1 }, { step: "private" }, { startupError: "private" }]) {
        await writeFile(file, JSON.stringify({ ...row, ...extra }));
        await assert.rejects(expired(), /未检测到/);
    }
    await writeFile(file, JSON.stringify({ ...row, step: "extension_ready", startupError: null }));
    await assert.rejects(expired(), /连接端点/);
    const detail = (startupError: string) => parseLine("native", JSON.stringify({ ...row, startupError, time: new Date().toISOString(),
        software: "sketchup", stage: "connect", code: "extension", attempt: 1 }))!.detail;
    assert.match(detail("system"), /step=extension_listen startupError=system/);
    assert.doesNotMatch(detail("private"), /private|pid=/);
});

test("SketchUp 激活滞后时只打开一次，等待期间仅查询，已激活直接绑定", async () => {
    const calls: string[] = [], progress: string[] = [];
    const responses = ["accepted", "waiting", "bound", "bound"];
    const client = { async call(op: string) { calls.push(op); return { state: responses.shift() }; } };
    await openMacModel(client, "copy", request, false, signal, text => progress.push(text));
    assert.deepEqual(calls, ["open_request", "open_status", "open_status"]);
    assert.deepEqual(progress, ["正在等待 SketchUp 激活工作副本", "正在确认 SketchUp 模型身份"]);
    await openMacModel(client, "copy", request, false, signal, () => {});
    assert.equal(calls.length, 4);
});

test("SketchUp 接管系统已打开的空白文件只查状态，不打开或初始化两次", async () => {
    const calls: string[] = [];
    await openMacModel({ async call(op, _file, data) {
        calls.push(op);
        assert.deepEqual(data, { ...request, blank: true, adopt: true });
        return { state: calls.length === 1 ? "waiting" : "bound", dispatched: true };
    } }, "copy.skp", { ...request, blank: true, adopt: true }, true, signal, () => {});
    assert.deepEqual(calls, ["open_status", "open_status"]);
});

test("SketchUp 同一打开请求已在等待或仍显示其他模型时只查询状态", async () => {
    for (const first of ["waiting", "wrong_document"]) {
        const calls: string[] = [], progress: string[] = [];
        const states = [first, "wrong_document", "bound"];
        await openMacModel({ async call(op, target, data) {
            assert.equal(target, "copy");
            assert.equal(data, request);
            calls.push(op);
            return { state: states.shift(), dispatched: true };
        } }, "copy", request, false, signal, text => progress.push(text));
        assert.deepEqual(calls, ["open_request", "open_status", "open_status"]);
        assert.match(progress[0], /等待/);
    }
});

test("SketchUp 激活超时区分空窗口与错误模型，继续只查状态，取消不绑定", async t => {
    const deadlines: number[] = [];
    let timer: AbortController;
    t.mock.method(AbortSignal, "timeout", (ms: number) => {
        deadlines.push(ms);
        timer = new AbortController();
        return timer.signal;
    });
    for (const state of ["waiting", "wrong_document"]) {
        const client = { async call(op: string) {
            assert.equal(op, "open_status");
            timer.abort();
            return { state };
        } };
        const code = state === "waiting" ? "awaiting_target_activation" : state;
        await assert.rejects(openMacModel(client, "copy", request, true, signal, () => {}), { code, retryable: false });
    }
    assert.deepEqual(deadlines, [300_000, 10_000, 300_000, 10_000]);
    const stop = new AbortController();
    await assert.rejects(openMacModel({ async call(op) {
        assert.equal(op, "open_status");
        stop.abort();
        return { state: "bound" };
    } }, "copy", request, true, stop.signal, () => {}), { name: "AbortError" });
});

test("SketchUp 拒绝打开、模板身份异常和状态查询断线均不重放", async () => {
    let calls = 0;
    const client = { async call(op: string) {
        calls++;
        if (op === "open_request") throw new SketchupError("拒绝", "open_rejected");
        throw new SketchupError("状态查询中断", "connection", true, true);
    } };
    await assert.rejects(openMacModel(client, "copy", request, false, signal, () => {}), { code: "open_rejected" });
    await assert.rejects(openMacModel(client, "copy", request, true, signal, () => {}), (error: SketchupError) => {
        assert.equal(nativeFailure(error, "open", true).outcome, "unknown");
        assert.equal(error.retryable, false);
        return true;
    });
    assert.equal(calls, 2);
    await assert.rejects(openMacModel({ async call() { return { state: "active", templateDigest: "invalid" }; } },
        "copy", { ...request, blank: true }, true, signal, () => {}), { code: "wrong_document" });
});

test("AutoCAD 权限提示显示实际运行程序，取消不跳转，确认只打开对应设置", async () => {
    const source = await readFile(new URL("../../../../apps/desktop/autocad/dialog.mjs", import.meta.url), "utf8");
    const opened: string[] = [];
    let response = 0;
    let trusted = false;
    let prompt: { message: string; detail: string; cancelId: number };
    const show = runInNewContext(source.replace(/^import .* from "electron";/, "").replace("export async", "async") + "\ncadDialog", {
        systemPreferences: { isTrustedAccessibilityClient(ask: boolean) { assert.equal(ask, false); return trusted; } },
        process: { platform: "darwin" }, app: { getVersion: () => "1.2.3", getPath: (name: string) => `/private/${name}` },
        dialog: { showMessageBox(_: unknown, options: typeof prompt) { prompt = options; return { response }; } },
        shell: { openExternal: (url: string) => opened.push(url) },
    });
    const parent = { isDestroyed: () => false };
    for (const [action, label, target] of [["accessibility", "辅助功能", "Accessibility"], ["automation", "自动化", "Automation"]]) {
        response = 0;
        await show(parent, { action });
        assert.equal(prompt!.cancelId, 0);
        assert.ok(prompt!.message.includes(label) && prompt!.detail.includes(`隐私与安全性 → ${label}`));
        assert.match(prompt!.detail, /1\.2\.3.*\/private\/exe/s);
        assert.equal(opened.length, 0);
        response = 1;
        await show(parent, { action });
        assert.ok(opened.pop()?.endsWith(`?Privacy_${target}`));
    }
    trusted = true;
    response = 0;
    await show(parent, { action: "accessibility" });
    assert.match(prompt!.detail, /已获辅助功能权限.*不要删除已有授权/);
    await show(parent, { action: "automation" });
    assert.match(prompt!.detail, /不能替代自动化授权/);
    assert.equal(opened.length, 0);
});

test("AutoCAD 未收到系统事件权限检查结果时不误报启动中或授权被拒", async () => {
    const cad = new CadClient(true);
    const reply = { ok: false, error: "busy", step: "permissions", appleScriptNumber: -609, not_started: true };
    Object.assign(cad, { client: { close: async () => {}, callTool: async () => ({ content: [{ type: "text", text: JSON.stringify(reply) }] }) } });
    await assert.rejects(cad.call("probe", "", {}, signal), error => {
        const failure = nativeFailure(error, "connect");
        assert.match(failure.message, /未收到.*系统事件.*权限检查/);
        assert.equal(failure.code, "busy");
        assert.equal(failure.retryable, true);
        assert.equal(failure.outcome, "not_started");
        assert.deepEqual(failure.diagnostic, { step: "permissions", appleScriptNumber: -609 });
        return true;
    });
});

test("AutoCAD 加载脚本失败保留派发状态，不自动重发", async () => {
    for (const not_started of [true, false]) {
        const cad = new CadClient(true);
        const reply = { ok: false, error: "lisp_load", step: "lisp", not_started };
        Object.assign(cad, { client: { close: async () => {}, callTool: async () => ({ content: [{ type: "text", text: JSON.stringify(reply) }] }) } });
        await assert.rejects(cad.call("draw", "copy", {}, signal), error => {
            const failure = nativeFailure(error, "draw", true);
            assert.equal(failure.code, "lisp_load");
            assert.match(failure.message, /AutoLISP.*核实图纸/);
            assert.equal(failure.retryable, false);
            assert.equal(failure.outcome, not_started ? "not_started" : "unknown");
            return true;
        });
    }
});

test("AutoCAD 已派发但仅有输出时保留诊断，不判定完成或重发", async () => {
    const cad = new CadClient(true);
    const reply = { ok: false, error: "busy", step: "receipt", receiptFiles: "output_only", openDispatched: true,
        receiptMs: 60000, not_started: false, path: "secret" };
    Object.assign(cad, { client: { close: async () => {}, callTool: async () => ({ content: [{ type: "text", text: JSON.stringify(reply) }] }) } });
    await assert.rejects(cad.call("open", "copy", {}, signal), error => {
        const failure = nativeFailure(error, "open", true);
        assert.equal(failure.outcome, "unknown");
        assert.equal(failure.retryable, false);
        assert.deepEqual(failure.diagnostic, { step: "receipt", receiptFiles: "output_only", openDispatched: true, receiptMs: 60000 });
        return true;
    });
});

test("AutoCAD 外层 MCP 先超时时保留失败环节，已派发请求不重试", async () => {
    for (const [op, step] of [["launch", "startup"], ["open", "document_wait"], ["save", "receipt"]]) {
        const cad = new CadClient(true);
        Object.assign(cad, { client: { close: async () => {}, callTool: async () => { throw new McpError(ErrorCode.RequestTimeout, "private"); } } });
        await assert.rejects(cad.call(op, "copy", {}, signal), { code: "busy", retryable: false, notStarted: op === "launch", diagnostic: { step } });
    }
});

test("原生连接反馈仅保留受控阶段、匿名关联与派发回执状态", () => {
    const row = { time: new Date().toISOString(), software: "autocad", stage: "open", code: "wrong_document", attempt: 2,
        step: "document_identity", appleScriptNumber: -1728, operation: "abcdef0123456789", elapsedMs: 760, windowState: "drawing",
        instanceMatched: true, targetMatched: false, openDispatched: true, editDispatched: false, receiptReceived: false, outcome: "unknown",
        target: "/Users/private/secret.dwg", title: "private", command: "(load private)", stderr: "https://private:key@host" };
    const detail = (extra = {}) => parseLine("native", JSON.stringify({ ...row, ...extra }))?.detail;
    assert.equal(detail(), "autocad open wrong_document attempt=2 step=document_identity osa=-1728 instanceMatched=true targetMatched=false openDispatched=true editDispatched=false receiptReceived=false window=drawing operation=abcdef0123456789 elapsedMs=760 outcome=unknown");
    for (const step of ["template_read", "file_launch"]) {
        assert.ok(detail({ step, code: "template" })?.includes(`step=${step}`));
        assert.doesNotMatch(detail({ step })!, /private|secret/);
    }
    for (const receiptFiles of ["output_only", "no_output"]) {
        const timing = detail({ receiptFiles, openDispatchMs: 0, focusMs: 3, documentMs: 200, receiptMs: 100 });
        assert.ok(timing?.includes(`receiptFiles=${receiptFiles} openDispatchMs=0 focusMs=3 documentMs=200 receiptMs=100`));
    }
    assert.doesNotMatch(detail({ receiptFiles: row.target, documentMs: -1 })!, /receiptFiles|documentMs|secret/);
    assert.equal(detail({ code: row.target }), undefined);
    assert.doesNotMatch(detail({ operation: row.target, outcome: row.target, step: row.command, targetMatched: row.target })!, /private|secret/);
});

test("AutoCAD macOS 桥接：焦点、弹窗、文档身份、回执截止与禁止重复打开", t => {
    const script = fileURLToPath(new URL("./native-mac-fixture.py", import.meta.url));
    const run = spawnSync(process.platform === "win32" ? "python" : "python3", ["-I", "-B", script], { encoding: "utf8", windowsHide: true });
    if (run.error && "code" in run.error && run.error.code === "ENOENT") return t.skip("无本地 Python，未执行桥接模拟");
    assert.equal(run.status, 0, run.stderr || run.error?.message);
});
