import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, access } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { unpackTar } from "modern-tar/fs";
import { distribution, version } from "./packages.js";

export const platform = `${process.platform}-${process.arch}`;
export const bundle = distribution(platform);
export const root = path.join(homedir(), ".infinite-canvas", "codex");
export const runtime = path.join(root, "runtimes", version, platform);
const suffix = process.platform === "win32" ? ".exe" : "";
export const executable = path.join(runtime, "bin", `codex${suffix}`);
export async function installed(folder = runtime) {
    const required = ["bin/codex", "bin/codex-code-mode-host", "codex-path/rg"];
    if (suffix) required.push("codex-resources/codex-command-runner", "codex-resources/codex-windows-sandbox-setup");
    try {
        await Promise.all(required.map(name => access(path.join(folder, name + suffix))));
        const result = await promisify(execFile)(path.join(folder, `bin/codex${suffix}`), ["--version"], { windowsHide: true, env: { ...process.env, CODEX_HOME: root } });
        return result.stdout.trim() === `codex-cli ${version}`;
    } catch { return false; }
}
type InstallProgress = (bytes: number, total: number, stage?: "extract" | "verify") => void;
let installing: Promise<void> | undefined;
export function install(source: "cdn" | "official", progress: InstallProgress, signal: AbortSignal) {
    return installing ??= download(source, progress, signal).finally(() => { installing = undefined; });
}
async function download(source: "cdn" | "official", progress: InstallProgress, signal: AbortSignal) {
    if (!bundle.sha256) throw Error("当前平台暂不支持 Codex");
    const res = await fetch(bundle[source], { signal });
    if (!res.ok || !res.body) throw Error(`下载失败 HTTP ${res.status}，请更换下载源`);
    const target = `${runtime}.${randomUUID()}`, old = `${target}.old`;
    const digest = createHash("sha256");
    const total = Number(res.headers.get("content-length"));
    let bytes = 0;
    let displayed: number | undefined;
    await mkdir(target, { recursive: true, mode: 0o700 });
    try {
        const meter = new Transform({ transform(chunk, _, done) {
            digest.update(chunk);
            bytes += chunk.length;
            // 仅在界面显示的整百分比或已下载 MB 发生变化时发送进度。
            const next = total ? Math.floor(bytes * 100 / total) : Number((bytes / 1048576).toFixed(1));
            if (next !== displayed) {
                displayed = next;
                progress(bytes, total);
            }
            done(null, chunk);
        } });
        const archive = path.join(target, "package.tgz");
        await pipeline(Readable.fromWeb(res.body as any), meter, createWriteStream(archive, { flags: "wx" }), { signal });
        if (digest.digest("hex") !== bundle.sha256) throw Error("安装包摘要不匹配，请更换下载源");
        progress(bytes, total, "extract");
        await pipeline(createReadStream(archive), createGunzip(), unpackTar(target, { strip: 3 }), { signal });
        await rm(archive);
        progress(bytes, total, "verify");
        if (!await installed(target)) throw Error("安装包校验失败，请更换下载源");
        signal.throwIfAborted();
        const replaced = await rename(runtime, old).then(() => true, error => { if (error.code !== "ENOENT") throw error; return false; });
        try { await rename(target, runtime); }
        catch (error) { if (replaced) await rename(old, runtime); throw error; }
        if (replaced) await rm(old, { recursive: true, force: true });
    } finally { await rm(target, { recursive: true, force: true }); }
}
