import { installStep, readInstallBytes, type InstallReporter } from "@infinite-canvas/shared/install-progress";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import type { NativeMcpSnapshot, NativeMcpState } from "@infinite-canvas/shared/agent-runtime";
import { access, appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const platforms = {
    "win32-x64": ["x86_64-pc-windows-msvc.zip", "dd9d6d6554bfab265bfa98aa8e8a406c5c3a7b97582f93de1f4d48d9154a0395"],
    "darwin-arm64": ["aarch64-apple-darwin.tar.gz", "2b25be1af546be330b340b0a76b99f989daa6d92678fdffb87438e661e9d88fb"],
    "darwin-x64": ["x86_64-apple-darwin.tar.gz", "6b91ae3de155f51bd1f5b74814821c79f016a176561f252cd9ddfb976939af2e"],
};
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

function safeMessage(value: unknown) {
    return String(value ?? "")
        .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
        .replace(/(authorization|api[-_ ]?key|token|password)\s*[:=]\s*\S+/gi, "$1=[REDACTED]")
        .replace(/data:[^,\s]+,[^\s]+/gi, "[DATA URL]")
        .slice(0, 500);
}

export function bridgeErrorDetails(error: unknown) {
    const value = error && typeof error === "object" ? error as Record<string, unknown> : {};
    const cause = value.cause && typeof value.cause === "object" ? value.cause as Record<string, unknown> : {};
    const pick = (key: string) => value[key] ?? cause[key];
    return {
        name: error instanceof Error ? error.name : "Error",
        message: safeMessage(error instanceof Error ? error.message : error),
        code: pick("code") == null ? undefined : String(pick("code")),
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

export async function installPythonBridge(params: {
    report?: InstallReporter; cwd: string; python: string; requirements: string; repo: string; commit: string; checksum: string;
    signal: AbortSignal; failure: (message: string) => Error;
}) {
    const { cwd, python, requirements, repo, commit, checksum, signal, failure, report } = params;
    const [archive, uvDigest] = uvPlatform();
    const labels: Record<string, string> = {
        "download-uv": "UV 下载",
        "download-source": "MCP 源码下载",
        "python-install": "Python 安装",
        "venv-create": "Python 虚拟环境创建",
        "dependency-sync": "Python 依赖同步",
    };
    const fail = (phase: string, message: string) => failure(`${labels[phase] ?? phase}失败：${message}`);
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    await recordBridgeDiagnostic(cwd, "install-start", { repo, commit });
    const env: NodeJS.ProcessEnv = { ...process.env, UV_PYTHON_INSTALL_DIR: join(cwd, "python"), UV_CACHE_DIR: join(cwd, "cache") };
    for (const key of Object.keys(env)) if (/^(UV_|PIP_|PYTHON)/i.test(key) && !["UV_CACHE_DIR", "UV_PYTHON_INSTALL_DIR"].includes(key)) delete env[key];
    const options = { signal, cwd, env, windowsHide: true };
    async function extract(url: string, name: string, digest: string, phase: string) {
        const done = phase === "download-uv" ? 1 : 3;
        const stage = phase === "download-uv" ? "正在下载 uv" : "正在下载 MCP 源码";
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
            throw fail(phase, details.message || "响应读取失败");
        }
        report?.(installStep("verifying", "正在校验并解压组件", done + 1, 9));
        const actual = createHash("sha256").update(bytes).digest("hex");
        if (actual !== digest) {
            await recordBridgeDiagnostic(cwd, `${phase}-failed`, { host, reason: "checksum", expected: digest, actual });
            throw fail(phase, "组件校验失败，未运行");
        }
        try {
            await writeFile(join(cwd, name), bytes);
            const tar = windows ? join(process.env.SystemRoot!, "System32", "tar.exe") : "/usr/bin/tar";
            await run(tar, ["-xf", name], options);
        } catch (error) {
            const details = bridgeErrorDetails(error);
            await recordBridgeDiagnostic(cwd, `${phase}-failed`, { host, ...details });
            throw fail(phase, `解压失败${details.code ? `（${details.code}）` : ""}`);
        }
        await recordBridgeDiagnostic(cwd, `${phase}-complete`, { host, file: name });
    }
    await extract(`https://github.com/astral-sh/uv/releases/download/0.11.16/uv-${archive}`, archive, uvDigest, "download-uv");
    await extract(`https://codeload.github.com/${repo}/zip/${commit}`, "source.zip", checksum, "download-source");
    const uv = join(cwd, windows ? "uv.exe" : `uv-${archive.replace(".tar.gz", "")}/uv`);
    const execute = (...args: string[]) => run(uv, ["--no-config", "--quiet", ...args], options);
    async function step(done: number, phase: string, ...args: string[]) {
        report?.(installStep("installing", labels[phase], done, 9));
        await recordBridgeDiagnostic(cwd, `${phase}-start`);
        try {
            await execute(...args);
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
    await step(7, "dependency-sync", "pip", "sync", "--python", python, "--require-hashes", "--only-binary", ":all:", requirements);
    await recordBridgeDiagnostic(cwd, "install-complete");
    report?.(installStep("verifying", "正在执行 MCP 自检", 8, 9));
    return options;
}
