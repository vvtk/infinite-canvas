import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { InstallStep } from "@infinite-canvas/shared/install-progress";
import { mirrorErrors, runtimeFailed } from "./progress.js";
import { parseLine } from "../server/feedback-diagnostics.js";
import { bridgeErrorDetails, prepareUv, syncDependencies, uvPlatform } from "../python-bridge.js";

async function setup(t: TestContext) {
    const cwd = await mkdtemp(join(tmpdir(), "native-mirrors-"));
    t.after(() => rm(cwd, { force: true, recursive: true }));
    const controller = new AbortController();
    const steps: InstallStep[] = [];
    const params = { cwd, python: "python", requirements: "locked.txt", signal: controller.signal, failure: (m: string) => Error(m), report: (s: InstallStep) => steps.push(s) };
    const log = () => readFile(join(cwd, "install-diagnostics.log"), "utf8");
    return { params, controller, steps, log };
}

test("uv 按清华、腾讯云、GitHub 各请求一次，断流及 HTTP 错误换源", { skip: !uvPlatform() }, async t => {
    const { params, steps, log } = await setup(t);
    const urls: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string) => {
        urls.push(url);
        if (urls.length === 1) throw Error("DNS secret");
        if (urls.length === 2) return new Response(new ReadableStream({ start(c) { c.error(Error("socket secret")); } }));
        return new Response(null, { status: 503 });
    });
    await assert.rejects(prepareUv(params), /已尝试清华镜像、腾讯云镜像和 GitHub 官方源/);
    assert.deepEqual(urls.map(url => new URL(url).hostname), ["pypi.tuna.tsinghua.edu.cn", "mirrors.cloud.tencent.com", "github.com"]);
    assert.match(urls[0], /uv-0\.11\.16-.*\.whl$/);
    assert.match(urls[2], /astral-sh\/uv\/releases\/download\/0\.11\.16\/uv-/);
    assert.doesNotMatch(await log(), /secret|https:/);
    assert.ok(steps.filter(s => s.status === "downloading").every(s => s.progress == null));
});

test("uv 等待响应和断流各计时 15 秒，未知长度的持续传输不受总时长限制", { skip: !uvPlatform() }, async t => {
    const { params, log, steps } = await setup(t);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let calls = 0;
    t.mock.method(globalThis, "fetch", (_url: string, { signal }: RequestInit) => {
        if (++calls === 1) return new Promise((_resolve, reject) => {
            signal!.addEventListener("abort", () => reject(signal!.reason));
            t.mock.timers.tick(15_000);
        });
        if (calls === 2) return new Response(new ReadableStream({ start() {
            void setImmediate().then(() => t.mock.timers.tick(15_000));
        } }));
        return new Response(new ReadableStream({ async start(c) {
            for (let i = 0; i < 3; i++) {
                await setImmediate();
                t.mock.timers.tick(14_999);
                if (signal!.aborted) return;
                c.enqueue(new Uint8Array([1]));
            }
            c.close();
        } }));
    });
    await assert.rejects(prepareUv(params), /校验失败/);
    assert.equal((await log()).match(/"reason":"timeout"/g)?.length, 2);
    assert.ok(steps.some(s => s.stage === "清华镜像连接超时，正在切换至「腾讯云镜像」"));
});

test("uv 新包哈希不符或用户取消立即停止，不请求后续镜像", { skip: !uvPlatform() }, async t => {
    const { params, controller } = await setup(t);
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response("invalid"));
    await assert.rejects(prepareUv(params), /校验失败/);
    assert.equal(fetch.mock.callCount(), 1);
    fetch.mock.mockImplementation(async () => { controller.abort(); throw Error("cancelled"); });
    await assert.rejects(prepareUv(params), { name: "AbortError" });
    assert.equal(fetch.mock.callCount(), 2);
});

test("uv 不信任损坏的 wheel、旧版压缩包和残留程序，缓存读取异常不切源", { skip: !uvPlatform() }, async t => {
    const { params, log } = await setup(t);
    const [archive, , wheel] = uvPlatform();
    for (const file of [archive, basename(wheel), "uv.exe"]) await writeFile(join(params.cwd, file), "corrupt");
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response("invalid"));
    await assert.rejects(prepareUv(params), /校验失败/);
    assert.equal((await log()).match(/"cache":"invalid"/g)?.length, 2);
    assert.equal(fetch.mock.callCount(), 1);
    await rm(join(params.cwd, archive));
    await mkdir(join(params.cwd, archive));
    await assert.rejects(prepareUv(params), /缓存读取失败/);
    assert.equal(fetch.mock.callCount(), 1);
});

function uvError(stderr: string) {
    return Object.assign(Error("private command"), { stderr });
}

test("依赖同步只使用当前源，网络问题、缺包切换，保留哈希及二进制限制", async t => {
    const { params, log, steps } = await setup(t);
    const indexes: string[] = [];
    await syncDependencies(params, async (args, env) => {
        const index = args[args.indexOf("--default-index") + 1];
        indexes.push(index);
        assert.deepEqual(args, ["pip", "sync", "--python", "python", "--require-hashes", "--only-binary", ":all:", "--default-index", index, "locked.txt"]);
        assert.deepEqual(env, { UV_HTTP_CONNECT_TIMEOUT: "10", UV_HTTP_TIMEOUT: "15", UV_HTTP_RETRIES: "0" });
        if (indexes.length === 1) throw uvError("Failed to fetch: https://private.invalid");
        if (indexes.length === 2) throw uvError("No solution found: there is no version of foo==1");
    });
    assert.deepEqual(indexes, ["https://pypi.tuna.tsinghua.edu.cn/simple/", "https://mirrors.cloud.tencent.com/pypi/simple/", "https://pypi.org/simple/"]);
    assert.doesNotMatch(await log(), /private|foo/);
    assert.ok(steps.some(s => s.stage === "腾讯云镜像缺少兼容包，正在切换至「PyPI 官方源」"));
});

test("依赖网络失败和不兼容分别提示，哈希、磁盘、冲突、取消均不切源", async t => {
    const { params, controller } = await setup(t);
    for (const [stderr, count, expected] of [
        ["Request failed: timed out", 3, /已尝试.*PyPI/],
        ["HTTP status 503", 3, /已尝试.*PyPI/],
        ["No solution found: has no usable wheels", 3, /预编译包/],
        ["Failed to download: Hash mismatch", 1, /校验失败/],
        ["Failed to download: No space left on device", 1, /磁盘空间/],
        ["No solution found: conflicting requirements", 1, /依赖冲突/],
        ["cancel", 1, /aborted/],
    ] as const) {
        let calls = 0;
        await assert.rejects(syncDependencies(params, async () => {
            calls++;
            if (stderr === "cancel") controller.abort();
            throw uvError(stderr);
        }), expected);
        assert.equal(calls, count);
    }
});

test("安装详情与反馈只显示固定提示、镜像标识、序号、缓存及失败类别", () => {
    const secret = "https://user:token@private.invalid /Users/private/sensitive";
    for (const message of Object.values(mirrorErrors)) {
        assert.equal(runtimeFailed(Error(message), false).error, message);
        assert.doesNotMatch(runtimeFailed(Error(message + secret), false).error!, /private|token/);
    }
    const detail = (data: object) => parseLine("sketchup", JSON.stringify({ time: new Date().toISOString(),
        phase: "download-uv-failed", message: secret, host: secret, ...data }))?.detail;
    assert.equal(detail({ source: "tuna", attempt: 1, cache: "miss", reason: "timeout" }),
        "sketchup download-uv-failed source=tuna attempt=1 cache=miss 超时");
    assert.equal(detail({ phase: "download-uv-complete", source: "cache", cache: "hit" }),
        "sketchup download-uv-complete source=cache cache=hit");
    assert.equal(detail({ phase: "dependency-sync-failed", source: "pypi", attempt: 3, reason: "missing" }),
        "sketchup dependency-sync-failed source=pypi attempt=3 缺少兼容包");
    assert.equal(detail({ source: secret, attempt: secret, cache: secret, reason: secret }), "sketchup download-uv-failed 异常");
    assert.doesNotMatch(JSON.stringify(bridgeErrorDetails(Object.assign(Error(secret), { code: secret }))), /private|token/);
});

test("uv 中途断流后下一源重置字节数和未知总量进度", { skip: !uvPlatform() }, async t => {
    const { params, steps } = await setup(t);
    let requests = 0;
    t.mock.method(globalThis, "fetch", async () => {
        if (++requests > 1) return new Response("invalid");
        return new Response(new ReadableStream({ async start(c) {
            c.enqueue(new Uint8Array(5));
            await setImmediate();
            c.error(Error("interrupted"));
        } }), { headers: { "content-length": "10" } });
    });
    await assert.rejects(prepareUv(params), /校验失败/);
    assert.ok(steps.some(s => s.received === 5 && s.total === 10));
    const switched = steps.find(s => s.stage.includes("腾讯云镜像 2/3"))!;
    assert.equal(switched.received, 0);
    assert.equal(switched.total, undefined);
    assert.equal(switched.progress, undefined);
});
