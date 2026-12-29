import { installStep, readInstallBytes, type InstallReporter } from "@infinite-canvas/shared/install-progress";
import { mirrorErrors } from "./plugins/progress.js";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import type { NativeMcpSnapshot, NativeMcpState } from "@infinite-canvas/shared/agent-runtime";
import { access, appendFile, chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const uvVersion = "0.11.16";
const mirrors = [
    { source: "tuna", name: "清华镜像", base: "https://pypi.tuna.tsinghua.edu.cn" },
    { source: "tencent", name: "腾讯云镜像", base: "https://mirrors.cloud.tencent.com/pypi" },
];
// 前两项仍是 GitHub 包名及摘要，安装目录版本不随镜像改变。wheel 路径及独立摘要固定来自 PyPI。
const platforms = {
    "win32-x64": [
        "x86_64-pc-windows-msvc.zip", "dd9d6d6554bfab265bfa98aa8e8a406c5c3a7b97582f93de1f4d48d9154a0395",
        `/packages/8f/38/99627cb995a03389b227ce4b12b08e770565d0aa7850cd0420973194a638/uv-${uvVersion}-py3-none-win_amd64.whl`,
        "e901aafa5007beffafe57bfa44e5e248d99fb5d97036a3718fd65cf9723c5cd3",
    ],
    "darwin-arm64": [
        "aarch64-apple-darwin.tar.gz", "2b25be1af546be330b340b0a76b99f989daa6d92678fdffb87438e661e9d88fb",
        `/packages/c7/26/c84580dfec5a87c36fb1218eac17c5194fa3e58e2a9232cf085d69eb6bed/uv-${uvVersion}-py3-none-macosx_11_0_arm64.whl`,
        "c75f9b5bac49b97131973910c220feac60fe47b10a333941b237ff0ae4b36721",
    ],
    "darwin-x64": [
        "x86_64-apple-darwin.tar.gz", "6b91ae3de155f51bd1f5b74814821c79f016a176561f252cd9ddfb976939af2e",
        `/packages/45/78/d5ca91c636ac88e902b6b3ff31ad32d2d02663232d844aff871467a323d2/uv-${uvVersion}-py3-none-macosx_10_12_x86_64.whl`,
        "01172238a75e42a5a55d12555cd9ec98bee24249f3645b98a4b32eb5f1ff5e43",
    ],
} as const;
const windows = process.platform === "win32";
const platform = `${process.platform}-${process.arch}`;

export function uvPlatform() {
    return platforms[platform as keyof typeof platforms];
}

export function bridgeInstalled(files: string[]) {
    return Promise.all(files.map(file => access(file))).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
    });
}

export function bridgeErrorDetails(error: unknown) {
    const value = error && typeof error === "object" ? error as Record<string, unknown> : {};
    const cause = value.cause && typeof value.cause === "object" ? value.cause as Record<string, unknown> : {};
    const pick = (key: string) => value[key] ?? cause[key];
    const code = String(pick("code") ?? "");
    return {
        code: /^(?:-?\d+|E[A-Z0-9_]+|UND_ERR_[A-Z_]+)$/.test(code) ? code : undefined,
        status: pick("status") == null ? undefined : Number(pick("status")),
        exitCode: pick("exitCode") == null ? undefined : Number(pick("exitCode")),
    };
}

export async function recordBridgeDiagnostic(cwd: string, phase: string, details: Record<string, unknown> = {}) {
    try {
        await mkdir(cwd, { recursive: true, mode: 0o700 });
        await appendFile(join(cwd, "install-diagnostics.log"), JSON.stringify({ time: new Date().toISOString(), phase, ...details }) + "\n", { encoding: "utf8", mode: 0o600 });
    } catch { /* Diagnostics must not change installation behavior. */ }
}

// 只检查当前版本所需文件。启动检查不能覆盖随后到达的连接事件。
export function nativeMcpStatus(mode: keyof NativeMcpSnapshot, inspect: () => Promise<{ files: string[] }>) {
    let state: NativeMcpState | undefined;
    let revision = 0;
    function set(next: NativeMcpState) {
        revision++;
        if (state === next) return;
        state = next;
        if (process.connected) process.send?.({ type: "native-mcp", mode, state });
    }
    async function check(fallback: NativeMcpState) {
        const start = revision;
        const installed = await inspect().then(({ files }) => bridgeInstalled(files)).catch(() => undefined);
        if (revision === start) set(installed === undefined ? "error" : installed ? fallback : "missing");
        return installed === true;
    }
    return {
        initial: check("stopped"), set,
        async connect<T>(signal: AbortSignal, start: () => Promise<T>) {
            if (state !== "running") set("connecting");
            try {
                const result = await start();
                if (state === "connecting") set("running");
                return result;
            } catch (error) {
                if (state === "connecting") void check(signal.aborted ? "stopped" : "error");
                throw error;
            }
        },
    };
}

type Installation = { cwd: string; report?: InstallReporter; signal: AbortSignal; failure: (message: string) => Error };
const tar = windows ? join(process.env.SystemRoot!, "System32", "tar.exe") : "/usr/bin/tar";

const switchReasons = { timeout: "连接超时", http: "请求失败", network: "网络异常", missing: "缺少兼容包" };

async function downloadUv(url: string, stage: string, signal: AbortSignal, report?: InstallReporter) {
    const timeout = new AbortController();
    const request = AbortSignal.any([signal, timeout.signal]);
    let timer: NodeJS.Timeout | undefined;
    function resetTimer() {
        clearTimeout(timer);
        timer = setTimeout(() => timeout.abort(), 15_000);
    }
    resetTimer();
    let status: number | undefined;
    try {
        const res = await fetch(url, { signal: request });
        if (!res.ok || !res.body) {
            status = res.status;
            await res.body?.cancel();
            throw Error("HTTP");
        }
        resetTimer();
        // 进度按百分比上报，空闲计时则必须按每个非空数据块重置，包括未知长度的响应。
        const stream = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                if (chunk.length) resetTimer();
                controller.enqueue(chunk);
            },
        }), { signal: request });
        const bytes = await readInstallBytes(new Response(stream, { headers: res.headers }),
            report && ((n, total) => report(installStep("downloading", stage, 1, 9, n, total))));
        request.throwIfAborted();
        return { bytes };
    } catch (error) {
        signal.throwIfAborted();
        const { code } = bridgeErrorDetails(error);
        const reason = timeout.signal.aborted || /TIMEOUT|ETIMEDOUT/.test(code ?? "") ? "timeout" : status ? "http" : "network";
        return { reason, status } as const;
    } finally {
        clearTimeout(timer);
    }
}

export async function prepareUv({ cwd, signal, report, failure }: Installation) {
    const [archive, digest, wheelPath, wheelDigest] = uvPlatform();
    const uv = join(cwd, windows ? "uv.exe" : `uv-${archive.replace(".tar.gz", "")}/uv`);
    const sources = [
        ...mirrors.map(m => ({ ...m, url: m.base + wheelPath, file: basename(wheelPath), digest: wheelDigest })),
        { source: "github", name: "GitHub 官方源", url: `https://github.com/astral-sh/uv/releases/download/${uvVersion}/uv-${archive}`, file: archive, digest },
    ];
    async function extract(file: string, info: { source: string; attempt?: number; cache?: string }) {
        try {
            signal.throwIfAborted();
            const dir = dirname(uv);
            await mkdir(dir, { recursive: true, mode: 0o700 });
            const member = file.endsWith(".whl") ? `uv-${uvVersion}.data/scripts/${basename(uv)}`
                : windows ? "uv.exe" : `${basename(dir)}/uv`;
            const strip = member.split("/").length - 1;
            await run(tar, ["-xf", file, "-C", dir, "--strip-components", String(strip), member], { signal, cwd, windowsHide: true });
            if (!windows) await chmod(uv, 0o755);
        } catch {
            signal.throwIfAborted();
            await recordBridgeDiagnostic(cwd, "download-uv-failed", { ...info, reason: "extract" });
            throw failure("uv 解压失败，请检查目录权限和磁盘空间");
        }
        await recordBridgeDiagnostic(cwd, "download-uv-complete", info);
        return uv;
    }

    signal.throwIfAborted();
    report?.(installStep("checking", "正在检查 uv 本地缓存", 1, 9));
    // 兼容已下载的官方压缩包。每次都重验并提取，不直接执行上次留下的程序。
    for (const [file, expected] of [[basename(wheelPath), wheelDigest], [archive, digest]]) {
        const path = join(cwd, file);
        let bytes: Buffer;
        try {
            bytes = await readFile(path, { signal });
        } catch (error) {
            signal.throwIfAborted();
            if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
            await recordBridgeDiagnostic(cwd, "download-uv-failed", { source: "cache", reason: "storage" });
            throw failure(mirrorErrors.cacheRead);
        }
        if (createHash("sha256").update(bytes).digest("hex") === expected) {
            report?.(installStep("verifying", "正在复用已下载的 uv 安装包", 2, 9));
            return extract(file, { source: "cache", cache: "hit" });
        }
        await recordBridgeDiagnostic(cwd, "download-uv-failed", { source: "cache", cache: "invalid", reason: "checksum" });
    }
    for (const [index, { source, name, url, file, digest }] of sources.entries()) {
        signal.throwIfAborted();
        const info = { source, attempt: index + 1, cache: "miss" };
        const stage = `正在下载 uv（${name} ${info.attempt}/${sources.length}）`;
        report?.(installStep("downloading", stage, 1, 9, 0));
        await recordBridgeDiagnostic(cwd, "download-uv-start", info);
        signal.throwIfAborted();
        const { bytes, reason, status } = await downloadUv(url, stage, signal, report);
        if (!bytes) {
            await recordBridgeDiagnostic(cwd, "download-uv-failed", { ...info, reason, status });
            signal.throwIfAborted();
            const next = sources[index + 1];
            if (next) report?.(installStep("downloading", `${name}${switchReasons[reason]}，正在切换至「${next.name}」`, 1, 9, 0));
            continue;
        }
        report?.(installStep("verifying", "正在校验 uv 安装包", 2, 9));
        if (createHash("sha256").update(bytes).digest("hex") !== digest) {
            await recordBridgeDiagnostic(cwd, "download-uv-failed", { ...info, reason: "checksum" });
            throw failure("uv 组件校验失败，未运行");
        }
        const path = join(cwd, file);
        const temporary = `${path}.${randomUUID()}.tmp`;
        try {
            await writeFile(temporary, bytes, { signal, mode: 0o600, flag: "wx" });
            signal.throwIfAborted();
            await rename(temporary, path);
        } catch {
            signal.throwIfAborted();
            await recordBridgeDiagnostic(cwd, "download-uv-failed", { ...info, reason: "storage" });
            throw failure(mirrorErrors.cacheWrite);
        } finally {
            await rm(temporary, { force: true });
        }
        return extract(file, info);
    }
    signal.throwIfAborted();
    throw failure(mirrorErrors.uv);
}

// uv 会把哈希、解压、磁盘等错误也包装为 Failed to download；仅明确的网络或缺包原因允许切源。
function dependencyFailure(stderr: string) {
    if (/hash mismatch|does not match (?:the )?hash|hashes did not match|hash verification failed/i.test(stderr)) return "checksum";
    if (/permission denied|access is denied|no space left|disk full|read-only file system|os error (?:5|13|28|112)\b/i.test(stderr)) return "storage";
    if (/failed to (?:extract|unpack|install)|conflicting requirements/i.test(stderr)) return "environment";
    if (/timed? out|timeout/i.test(stderr)) return "timeout";
    if (/HTTP (?:status )?(?:(?:client|server) error )?\(?[45]\d\d|status code [45]\d\d/i.test(stderr)) return "http";
    if (/request failed|failed to fetch|error sending request|dns error|connection (?:reset|refused|closed)|network is unreachable|error decoding response body|broken pipe|unexpected eof while reading response/i.test(stderr)) return "network";
    if (/no usable wheels|no compatible wheels|no matching distribution|no version of |was not found in the package registry|no versions of |only the following versions of |no wheels with a matching/i.test(stderr)) return "missing";
    return "environment";
}

export async function syncDependencies(
    { cwd, signal, report, failure, python, requirements }: Installation & { python: string; requirements: string },
    execute: (args: string[], env: NodeJS.ProcessEnv) => Promise<unknown>,
) {
    const sources = [...mirrors, { source: "pypi", name: "PyPI 官方源", base: "https://pypi.org" }];
    for (const [index, { source, name, base }] of sources.entries()) {
        signal.throwIfAborted();
        const info = { source, attempt: index + 1 };
        report?.(installStep("installing", `正在同步 Python 依赖（${name} ${info.attempt}/${sources.length}）`, 7, 9));
        await recordBridgeDiagnostic(cwd, "dependency-sync-start", info);
        signal.throwIfAborted();
        try {
            await execute(["pip", "sync", "--python", python, "--require-hashes", "--only-binary", ":all:",
                "--default-index", `${base}/simple/`, requirements], {
                UV_HTTP_CONNECT_TIMEOUT: "10", UV_HTTP_TIMEOUT: "15", UV_HTTP_RETRIES: "0",
            });
        } catch (error) {
            signal.throwIfAborted();
            const reason = dependencyFailure(error instanceof Error && "stderr" in error ? String(error.stderr) : "");
            await recordBridgeDiagnostic(cwd, "dependency-sync-failed", { ...info, reason });
            signal.throwIfAborted();
            if (reason === "checksum") throw failure("Python 依赖组件校验失败，已停止安装。");
            if (reason === "storage") throw failure(mirrorErrors.storage);
            if (reason === "environment") throw failure(mirrorErrors.environment);
            const next = sources[index + 1];
            if (next) {
                report?.(installStep("installing", `${name}${switchReasons[reason]}，正在切换至「${next.name}」`, 7, 9));
                continue;
            }
            if (reason === "missing") throw failure(mirrorErrors.missing);
            throw failure(mirrorErrors.dependencies);
        }
        signal.throwIfAborted();
        await recordBridgeDiagnostic(cwd, "dependency-sync-complete", info);
        return;
    }
}

export async function installPythonBridge(params: Installation & {
    python: string; requirements: string; repo: string; commit: string; checksum: string;
}) {
    const { cwd, repo, commit, checksum, signal, failure, report } = params;
    const labels: Record<string, string> = {
        "download-source": "MCP 源码下载",
        "python-install": "Python 安装",
        "venv-create": "Python 虚拟环境创建",
    };
    const fail = (phase: string, message: string) => failure(`${labels[phase] ?? phase}失败：${message}`);
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    await recordBridgeDiagnostic(cwd, "install-start", { repo, commit });
    const env: NodeJS.ProcessEnv = { ...process.env, UV_PYTHON_INSTALL_DIR: join(cwd, "python"), UV_CACHE_DIR: join(cwd, "cache") };
    for (const key of Object.keys(env)) if (/^(UV_|PIP_|PYTHON)/i.test(key) && !["UV_CACHE_DIR", "UV_PYTHON_INSTALL_DIR"].includes(key)) delete env[key];
    const options = { signal, cwd, env, windowsHide: true };
    async function extractSource(url: string, name: string, digest: string) {
        const phase = "download-source", done = 3, stage = "正在下载 MCP 源码";
        report?.(installStep("downloading", stage, done, 9, 0));
        const host = new URL(url).hostname;
        await recordBridgeDiagnostic(cwd, `${phase}-start`, { host, file: name });
        let res: Response;
        try {
            res = await fetch(url, { signal });
        } catch (error) {
            const details = bridgeErrorDetails(error);
            await recordBridgeDiagnostic(cwd, `${phase}-failed`, { host, ...details });
            if (details.code === "ENOTFOUND" || details.code === "EAI_AGAIN") throw fail(phase, `无法解析 ${host}（${details.code}），请检查 DNS 或代理设置`);
            if (details.code === "ECONNREFUSED" || details.code === "ETIMEDOUT") throw fail(phase, `无法连接 ${host}（${details.code}），请检查网络或代理设置`);
            throw fail(phase, "网络请求失败，请检查网络或代理设置");
        }
        if (!res.ok) {
            await recordBridgeDiagnostic(cwd, `${phase}-failed`, { host, status: res.status });
            throw fail(phase, `HTTP ${res.status}，请检查网络后重试`);
        }
        let bytes: Buffer;
        try {
            const data = await readInstallBytes(res, report && ((received, total) => report(installStep("downloading", stage, done, 9, received, total))));
            bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        } catch (error) {
            const details = bridgeErrorDetails(error);
            await recordBridgeDiagnostic(cwd, `${phase}-failed`, { host, ...details });
            throw fail(phase, "网络请求失败，请检查网络或代理设置");
        }
        report?.(installStep("verifying", "正在校验并解压组件", done + 1, 9));
        const actual = createHash("sha256").update(bytes).digest("hex");
        if (actual !== digest) {
            await recordBridgeDiagnostic(cwd, `${phase}-failed`, { host, reason: "checksum", expected: digest, actual });
            throw fail(phase, "组件校验失败，未运行");
        }
        try {
            await writeFile(join(cwd, name), bytes);
            await run(tar, ["-xf", name], options);
        } catch (error) {
            const details = bridgeErrorDetails(error);
            await recordBridgeDiagnostic(cwd, `${phase}-failed`, { host, ...details });
            throw fail(phase, `解压失败${details.code ? `（${details.code}）` : ""}`);
        }
        await recordBridgeDiagnostic(cwd, `${phase}-complete`, { host, file: name });
    }
    const uv = await prepareUv(params);
    signal.throwIfAborted();
    await extractSource(`https://codeload.github.com/${repo}/zip/${commit}`, "source.zip", checksum);
    const execute = (args: string[], http?: NodeJS.ProcessEnv) => run(uv, ["--no-config", "--quiet", ...args],
        http ? { ...options, env: { ...env, ...http } } : options);
    async function step(done: number, phase: string, ...args: string[]) {
        report?.(installStep("installing", labels[phase], done, 9));
        await recordBridgeDiagnostic(cwd, `${phase}-start`);
        try {
            signal.throwIfAborted();
            await execute(args);
            await recordBridgeDiagnostic(cwd, `${phase}-complete`);
        } catch (error) {
            const details = bridgeErrorDetails(error);
            const stderr = error instanceof Error && "stderr" in error ? String(error.stderr) : "";
            const reason = /hash mismatch|does not match (?:the )?hash|hashes did not match/i.test(stderr) ? "组件校验失败"
                : /failed to fetch|request failed|error sending request|timed out|failed to download/i.test(stderr) ? "网络请求失败，请检查网络或代理设置"
                : /no usable wheels|no solution found|no compatible wheels/i.test(stderr) ? "Python 依赖与当前环境不兼容"
                : undefined;
            await recordBridgeDiagnostic(cwd, `${phase}-failed`, { ...details, reason });
            throw fail(phase, reason ?? (details.code ? `（${details.code}）` : "命令执行失败"));
        }
    }
    await step(5, "python-install", "python", "install", "3.12.13", "--no-bin");
    await step(6, "venv-create", "venv", "--clear", "--managed-python", "--python", "3.12.13", "env");
    await syncDependencies(params, execute);
    signal.throwIfAborted();
    report?.(installStep("verifying", "正在执行 MCP 自检", 8, 9));
    return options;
}
