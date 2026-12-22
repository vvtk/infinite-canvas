import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import type { NativeMcpSnapshot, NativeMcpState } from "@infinite-canvas/shared/agent-runtime";
import { access, mkdir, writeFile } from "node:fs/promises";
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
    }
    void check("stopped");
    return {
        set,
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
    cwd: string; python: string; requirements: string; repo: string; commit: string; checksum: string;
    signal: AbortSignal; failure: (message: string) => Error;
}) {
    const { cwd, python, requirements, repo, commit, checksum, signal, failure } = params;
    const [archive, uvDigest] = uvPlatform();
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    const env: NodeJS.ProcessEnv = { ...process.env, UV_PYTHON_INSTALL_DIR: join(cwd, "python"), UV_CACHE_DIR: join(cwd, "cache") };
    for (const key of Object.keys(env)) if (/^(UV_|PIP_|PYTHON)/i.test(key) && !["UV_CACHE_DIR", "UV_PYTHON_INSTALL_DIR"].includes(key)) delete env[key];
    const options = { signal, cwd, env, windowsHide: true };
    async function extract(url: string, name: string, digest: string) {
        let res: Response;
        try {
            res = await fetch(url, { signal });
        } catch (error) {
            const cause = error && typeof error === "object" && "cause" in error ? error.cause : undefined;
            const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
            if (code === "ENOTFOUND" || code === "EAI_AGAIN") throw failure(`组件下载失败：无法解析 ${new URL(url).hostname}（${code}），请检查 DNS 或代理设置`);
            if (code === "ECONNREFUSED" || code === "ETIMEDOUT") throw failure(`组件下载失败：无法连接 ${new URL(url).hostname}（${code}），请检查网络或代理设置`);
            throw failure(`组件下载失败：${error instanceof Error ? error.message : String(error)}`);
        }
        if (!res.ok) throw failure(`组件下载失败 HTTP ${res.status}，请检查网络后重试`);
        const bytes = Buffer.from(await res.arrayBuffer());
        if (createHash("sha256").update(bytes).digest("hex") !== digest) throw failure("组件校验失败，未运行");
        await writeFile(join(cwd, name), bytes);
        const tar = windows ? join(process.env.SystemRoot!, "System32", "tar.exe") : "/usr/bin/tar";
        await run(tar, ["-xf", name], options);
    }
    await extract(`https://github.com/astral-sh/uv/releases/download/0.11.16/uv-${archive}`, archive, uvDigest);
    await extract(`https://codeload.github.com/${repo}/zip/${commit}`, "source.zip", checksum);
    const uv = join(cwd, windows ? "uv.exe" : `uv-${archive.replace(".tar.gz", "")}/uv`);
    const execute = (...args: string[]) => run(uv, ["--no-config", "--quiet", ...args], options);
    await execute("python", "install", "3.12.13", "--no-bin");
    await execute("venv", "--clear", "--managed-python", "--python", "3.12.13", "env");
    await execute("pip", "sync", "--python", python, "--require-hashes", "--only-binary", ":all:", requirements);
    return options;
}
