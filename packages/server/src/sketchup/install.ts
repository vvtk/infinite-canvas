import type { InstallReporter } from "@infinite-canvas/shared/install-progress";
import { arm64Required, installed, runtimeFailed, runtimeInstall } from "../plugins/progress.js";
import { NativeError } from "../native-operation.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { bridgeInstalled, bridgeErrorDetails, installPythonBridge, recordBridgeDiagnostic, uvPlatform } from "../python-bridge.js";

const repo = "zinin/sketchup-mcp2";
const commit = "926205f9d0f329e815200002778f95977bcc14f9"; // v0.5.0
const checksum = "cea06c160fd0bac4014030e4911ec7a619d1b0bfcbb20ed715e93a656e9bd2ed";
export const sketchupRoot = join(homedir(), ".infinite-canvas", "sketchup");
export class SketchupError extends NativeError {}

export function checkSketchupArchitecture() {
    if (process.platform === "darwin" && process.arch === "x64" && process.env.INFINITE_CANVAS_ROSETTA === "1") {
        throw new SketchupError(arm64Required, "architecture");
    }
}

export async function bridge() {
    checkSketchupArchitecture();
    const assets = process.env.INFINITE_CANVAS_SKETCHUP;
    if (!assets || !uvPlatform()) throw new SketchupError("仅支持 Windows x64 和 macOS 桌面版");
    // cryptography 49 起不再发布 Intel Mac 预编译包，其他平台保持原清单和缓存键。
    const intelMac = process.platform === "darwin" && process.arch === "x64";
    const requirements = join(assets, intelMac ? "darwin-x64.txt" : "requirements.txt");
    const version = createHash("sha256").update(commit).update(uvPlatform()[1]).update(await readFile(requirements)).digest("hex").slice(0, 12);
    const cwd = join(sketchupRoot, `${process.platform}-${process.arch}-${version}`);
    const source = join(cwd, `sketchup-mcp2-${commit}`);
    const python = join(cwd, "env", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    const marker = join(cwd, "ready");
    const args = ["-I", "-B", "-X", "utf8", join(assets, "bridge.py"), join(source, "src")];
    const launch = { command: python, cwd, args };
    const files = [marker, python, join(source, "src/sketchup_mcp/connection.py"), join(source, "mcp_for_sketchup/mcp_for_sketchup/main.rb")];
    return { files, launch, source, assets, marker, version, requirements };
}

async function ensureRuntime(confirm: () => Promise<boolean>, signal: AbortSignal, preflight?: InstallReporter) {
    const { files, launch, source, assets, marker, version, requirements } = await bridge();
    if (!await bridgeInstalled(files).catch(() => false)) {
        const { cwd, command: python, args } = launch;
        if (!await confirm()) throw new SketchupError("已取消安装 SketchUp 连接组件", "cancelled");
        const report = runtimeInstall("sketchup", "SketchUp MCP", preflight);
        try {
            const options = await installPythonBridge({ report, cwd, python, requirements, repo, commit, checksum, signal, failure: message => new SketchupError(message) });
            await recordBridgeDiagnostic(cwd, "mcp-check-start");
            try {
                await promisify(execFile)(python, [...args, "--check"], options);
                await recordBridgeDiagnostic(cwd, "mcp-check-complete");
            } catch (error) {
                const details = bridgeErrorDetails(error);
                await recordBridgeDiagnostic(cwd, "mcp-check-failed", details);
                throw new SketchupError(`MCP 检查失败${details.code ? `（${details.code}）` : ""}`);
            }
            signal.throwIfAborted();
            await writeFile(marker, version);
            if (!preflight) report(installed);
            await recordBridgeDiagnostic(cwd, "ready-written");
            await recordBridgeDiagnostic(cwd, "install-complete");
        } catch (error) {
            if (!preflight) report(runtimeFailed(error, signal.aborted));
            if (signal.aborted) throw new SketchupError("已取消安装 SketchUp 连接组件", "cancelled");
            if (error instanceof SketchupError) throw error;
            const details = bridgeErrorDetails(error);
            await recordBridgeDiagnostic(cwd, "install-failed", details);
            throw new SketchupError(`SketchUp 组件安装未完成${details.code ? `（${details.code}）` : ""}，请查看 install-diagnostics.log`);
        }
    }
    return { launch, source, assets };
}

export function prepare(signal: AbortSignal, report?: InstallReporter) {
    return ensureRuntime(async () => true, signal, report);
}

export function runtime(confirm: () => Promise<boolean>, signal: AbortSignal) {
    return ensureRuntime(confirm, signal);
}
