import type { InstallReporter } from "@infinite-canvas/shared/install-progress";
import { installed, runtimeFailed, runtimeInstall } from "../plugins/progress.js";
import { NativeError } from "../native-operation.js";
import { bridgeInstalled, installPythonBridge, uvPlatform } from "../python-bridge.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const windows = process.platform === "win32";
const platform = `${process.platform}-${process.arch}`;
const [repo, commit, checksum] = windows
    ? ["AnCode666/multiCAD-mcp", "d724ee4cbc49dffc0f51f61608d02dbc5e1ed3a8", "a0eb9f99b0c40ad8b062ea88c5c7faa518e8438fb30a3be1185edc66589acd2e"]
    : ["medjbilou/autocad-mac-mcp", "f6375ec82aed94e966e08f8bd708b472b5132154", "e43d50e6f65ddfa381dcd97f735414c8a508670ac1fbcd0f07e4060cebfca73e"];
export const cadRoot = join(homedir(), ".infinite-canvas", "autocad");
export class CadError extends NativeError {}

// 由桌面宿主传入只读资源目录；不在项目目录查找解释器、配置或脚本。
export async function bridge() {
    const assets = process.env.INFINITE_CANVAS_CAD;
    if (!assets || !uvPlatform()) throw new CadError("仅支持 Windows x64 和 macOS 桌面版");
    const [, uvDigest] = uvPlatform();
    const requirements = join(assets, `${platform}.txt`);
    const version = createHash("sha256").update(commit).update(uvDigest).update(await readFile(requirements)).digest("hex").slice(0, 12);
    const cwd = join(cadRoot, `${platform}-${version}`);
    const source = join(cwd, `${repo.split("/")[1]}-${commit}`, windows ? "src" : "");
    const python = join(cwd, "env", windows ? "Scripts/python.exe" : "bin/python");
    const marker = join(cwd, "ready");
    const launch = { command: python, cwd, args: ["-I", "-B", "-X", "utf8", join(assets, "bridge.py"), source] };
    return { files: [marker, python, join(source, "server.py")], launch, marker, version, requirements };
}

async function ensureRuntime(confirm: () => Promise<boolean>, signal: AbortSignal, preflight?: InstallReporter) {
    const { files, launch, marker, version, requirements } = await bridge();
    if (await bridgeInstalled(files).catch(() => false)) return launch;
    const { cwd, command: python } = launch;
    if (!await confirm()) throw new CadError("已取消安装 AutoCAD 连接组件", "cancelled");
    const report = runtimeInstall("autocad", "AutoCAD MCP", preflight);
    try {
        const options = await installPythonBridge({ report, cwd, python, requirements, repo, commit, checksum, signal, failure: message => new CadError(message) });
        await run(python, [...launch.args, "--check"], options);
        await writeFile(marker, version);
        if (!preflight) report(installed);
        return launch;
    } catch (error) {
        if (!preflight) report(signal.aborted ? { status: "cancelled", stage: "已取消" } : runtimeFailed);
        if (error instanceof CadError) throw error;
        if (signal.aborted) throw new CadError("已取消安装 AutoCAD 连接组件", "cancelled");
        const cause = error && typeof error === "object" && "cause" in error ? error.cause : undefined;
        const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
        const detail = code ? `（${String(code)}）` : error instanceof Error ? `：${error.message}` : "";
        throw new CadError(`AutoCAD 连接组件安装未完成${detail}，请检查 GitHub、PyPI 网络及磁盘空间后重试`);
    }
}

export function prepare(signal: AbortSignal, report?: InstallReporter) {
    return ensureRuntime(async () => true, signal, report);
}

export function runtime(confirm: () => Promise<boolean>, signal: AbortSignal) {
    return ensureRuntime(confirm, signal);
}
