import type { InstallReporter } from "@infinite-canvas/shared/install-progress";
import { installed, runtimeFailed, runtimeInstall } from "../plugins/progress.js";
import { NativeError } from "../native-operation.js";
import { bridgeErrorDetails, bridgeInstalled, installPythonBridge, recordBridgeDiagnostic, uvPlatform } from "../python-bridge.js";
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
        await recordBridgeDiagnostic(cwd, "mcp-check-start");
        try {
            await run(python, [...launch.args, "--check"], options);
        } catch (error) {
            await recordBridgeDiagnostic(cwd, "mcp-check-failed", bridgeErrorDetails(error));
            signal.throwIfAborted();
            throw new CadError("AutoCAD MCP 检查失败，请查看安装诊断。");
        }
        await recordBridgeDiagnostic(cwd, "mcp-check-complete");
        signal.throwIfAborted();
        await writeFile(marker, version);
        await recordBridgeDiagnostic(cwd, "install-complete");
        if (!preflight) report(installed);
        return launch;
    } catch (error) {
        if (!preflight) report(runtimeFailed(error, signal.aborted));
        if (signal.aborted) throw new CadError("已取消安装 AutoCAD 连接组件", "cancelled");
        if (error instanceof CadError) throw error;
        await recordBridgeDiagnostic(cwd, "install-failed", bridgeErrorDetails(error));
        throw new CadError("AutoCAD 连接组件安装未完成，请检查安装诊断和磁盘空间后重试。");
    }
}

export function prepare(signal: AbortSignal, report?: InstallReporter) {
    return ensureRuntime(async () => true, signal, report);
}

export function runtime(confirm: () => Promise<boolean>, signal: AbortSignal) {
    return ensureRuntime(confirm, signal);
}
