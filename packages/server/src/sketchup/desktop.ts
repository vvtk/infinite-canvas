import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { readDiskJson, writeDiskJson } from "../storage/records.js";
import { checkSketchupArchitecture, SketchupError, runtime, sketchupRoot } from "./install.js";
import { bridgeErrorDetails, recordBridgeDiagnostic } from "../python-bridge.js";
import type { SketchupClient } from "./client.js";

const run = promisify(execFile);
const windows = process.platform === "win32";
const preferred = join(sketchupRoot, "application.json");
type Installation = { file: string; year: string; pid?: number; welcome?: boolean };
type Dialog = <T>(action: string, fields?: Record<string, string>) => Promise<T>;
const exists = (file: string) => access(file).then(() => true, () => false);

const ambiguous = () => new SketchupError("检测到多个 SketchUp 实例，无法确认目标。请只保留需要连接的实例后重试。", "ambiguous");

async function detect(selected: string | undefined, signal: AbortSignal, preferredPid?: number): Promise<Installation | undefined> {
    if (windows) {
        const script = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$running = @(Get-Process -Name SketchUp -ErrorAction SilentlyContinue | Where-Object Path)
if ($running.Count -gt 1) {
    $running = @($running | Where-Object Id -eq ([int]$env:IC_SKETCHUP_PID))
    if ($running.Count -ne 1) { Write-Output 'ambiguous'; exit }
}
$paths = @($running.Path) + @($env:IC_SKETCHUP_PATH)
$paths += @(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'SketchUp*' -and $_.InstallLocation } | ForEach-Object { Join-Path $_.InstallLocation SketchUp.exe; Join-Path $_.InstallLocation 'SketchUp\\SketchUp.exe' })
$paths += @(Get-Item "$env:ProgramFiles\\SketchUp\\SketchUp *\\SketchUp.exe","$env:ProgramFiles\\SketchUp\\SketchUp *\\SketchUp\\SketchUp.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | ForEach-Object FullName)
foreach($path in $paths) {
    if(!$path -or !(Test-Path -LiteralPath $path -PathType Leaf)) { continue }
    $app = Get-Item -LiteralPath $path
    if($app.Name -ne 'SketchUp.exe' -or $app.VersionInfo.ProductName -notlike '*SketchUp*') { continue }
    $proc = $running | Where-Object Path -eq $app.FullName | Select-Object -First 1
    @{file=$app.FullName; year=[string](2000 + $app.VersionInfo.FileMajorPart % 100); pid=$proc.Id; welcome=$proc.MainWindowTitle -match '^(欢迎使用|Welcome to) *SketchUp$'} | ConvertTo-Json -Compress
    break
}`;
        const powershell = join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0/powershell.exe");
        const { stdout } = await run(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], { signal, windowsHide: true, env: { ...process.env, IC_SKETCHUP_PATH: selected ?? "", IC_SKETCHUP_PID: String(preferredPid ?? 0) } });
        if (stdout.trim() === "ambiguous") throw ambiguous();
        return stdout.trim() ? JSON.parse(stdout) : undefined;
    }
    const { stdout } = await run("/bin/ps", ["-ax", "-o", "pid=,comm="], { signal });
    const running = [...stdout.matchAll(/^\s*(\d+) (.+\/SketchUp\.app)\/Contents\/MacOS\/SketchUp$/gim)];
    const match = running.length > 1 ? running.find(m => Number(m[1]) === preferredPid) : running[0];
    if (running.length && !match) throw ambiguous();
    const apps = (await readdir("/Applications")).filter(n => /^SketchUp \d{4}$/.test(n)).sort().reverse();
    for (const file of [match?.[2], selected, ...apps.map(n => join("/Applications", n, "SketchUp.app"))]) {
        if (!file || basename(file) !== "SketchUp.app" || !await exists(join(file, "Contents/MacOS/SketchUp"))) continue;
        const info = await run("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleShortVersionString", join(file, "Contents/Info.plist")], { signal });
        const year = String(2000 + parseInt(info.stdout, 10) % 100);
        return { file, year, pid: match?.[2] === file ? Number(match[1]) : undefined };
    }
}

export async function installExtension(plugins: string, source: string, assets: string) {
    const root = join(plugins, "ic_sketchup");
    const loader = join(plugins, "ic_sketchup.rb");
    const upstream = join(source, "mcp_for_sketchup/mcp_for_sketchup");
    const marker = join(root, "infinite-canvas.json");
    const old = await readDiskJson<{ owner: string }>(marker);
    if (old?.owner !== "infinite-canvas" && (await exists(root) || await exists(loader))) {
        throw new SketchupError("存在同名 SketchUp 扩展，未覆盖。请检查扩展目录。");
    }
    await mkdir(root, { recursive: true });
    await writeDiskJson(marker, { owner: "infinite-canvas" });
    // Keep the upstream API and authenticated transport, but not its global menu, settings or listener.
    for (const path of await readdir(upstream, { recursive: true })) {
        if (!path.endsWith(".rb")) continue;
        let code = (await readFile(join(upstream, path), "utf8")).replaceAll("MCPforSketchUp", "InfiniteCanvasSketchup");
        if (path === "main.rb") {
            const end = code.indexOf("  # Hydrate Config");
            if (end < 0) throw new SketchupError("SketchUp 扩展入口与固定版本不匹配");
            code = code.slice(0, end) + "end\n" + await readFile(join(assets, "camera.rb"), "utf8") + "\n" + await readFile(join(assets, "guard.rb"), "utf8");
        } else if (path.replaceAll("\\", "/") === "handlers/view.rb") {
            // Upstream scales the window, even when a camera has a fixed image frame.
            const scale = "scale = max_size.to_f / [vw, vh].max";
            if (!code.includes(scale)) throw new SketchupError("SketchUp 截图组件与固定版本不匹配");
            code = code.replace(scale, `ratio = view.camera.aspect_ratio
        vw = vh * ratio if view_preset == 'current' && ratio > 0
        ${scale}`);
        }
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), code);
    }
    for (const file of ["LICENSE", "NOTICE"]) await writeFile(join(root, file), await readFile(join(assets, file)));
    await writeFile(loader, await readFile(join(assets, "ic_sketchup.rb")));
}

export async function windowsTemplate(year: string) {
    const file = join(process.env.LOCALAPPDATA!, "SketchUp", `SketchUp ${year}`, "SketchUp/PrivatePreferences.json");
    const prefs = await readDiskJson<{ "This Computer Only"?: { Preferences?: Record<string, unknown> } }>(file).catch(() => null);
    const template = prefs?.["This Computer Only"]?.Preferences?.[`DefaultTemplate${year.slice(-2)}`];
    if (typeof template !== "string" || !isAbsolute(template) || !/\.skp$/i.test(template) || !await exists(template)) {
        throw new SketchupError("请先在 SketchUp 中选择可用的默认模板，再重新新建模型。");
    }
    return template;
}

// 权限扩大时同步更新安装提示并提升此版本。初版成功安装的回执已明确授权任意 Ruby。
const permissionVersion = 1;
const extensionReceipt = z.object({
    source: z.string().min(1), guard: z.string().regex(/^[a-f0-9]{64}$/), permissionVersion: z.number().default(1),
});

export async function prepareSketchupExtension(plugins: string, installed: string, approve: () => Promise<boolean>,
    signal: AbortSignal, status: (text: string) => void, load = runtime) {
    const previous = extensionReceipt.safeParse(await readDiskJson(installed)).data;
    const root = join(plugins, "ic_sketchup");
    const marker = await readDiskJson<{ owner: string }>(join(root, "infinite-canvas.json"));
    const authorized = previous?.permissionVersion === permissionVersion &&
        marker?.owner === "infinite-canvas" && await exists(join(plugins, "ic_sketchup.rb")) && await exists(join(root, "main.rb"));
    let confirmed = authorized;
    async function confirm() {
        signal.throwIfAborted();
        if (!confirmed) confirmed = await approve();
        signal.throwIfAborted();
        if (confirmed) status("安装组件中");
        return confirmed;
    }
    const { source, assets, launch } = await load(confirm, signal);
    const hash = createHash("sha256");
    for (const file of ["camera.rb", "guard.rb", "ic_sketchup.rb"]) hash.update(await readFile(join(assets, file)));
    const guard = hash.digest("hex");
    const updated = !authorized || previous?.source !== source || previous.guard !== guard;
    if (updated) {
        if (!await confirm()) throw new SketchupError("已取消安装 SketchUp 扩展", "cancelled");
        try {
            await recordBridgeDiagnostic(launch.cwd, "extension-install-start");
            await installExtension(plugins, source, assets);
            await recordBridgeDiagnostic(launch.cwd, "extension-install-complete");
        } catch (error) {
            await recordBridgeDiagnostic(launch.cwd, "extension-install-failed", bridgeErrorDetails(error));
            throw error;
        }
        await writeDiskJson(installed, { source, guard, permissionVersion });
    }
    return { launch, updated };
}

export async function connectSketchup(client: SketchupClient, ask: Dialog, signal: AbortSignal, status: (text: string) => void,
    prepareLaunch: (year: string) => Promise<string>, preferredPid?: number, requireRunning = false) {
    checkSketchupArchitecture();
    const saved = await readDiskJson<Installation>(preferred);
    let app = await detect(saved?.file, signal, preferredPid);
    if (requireRunning && (!app?.pid || app.pid !== preferredPid)) {
        throw new SketchupError("SketchUp 实例已改变，请重新确认连接。", "instance_changed");
    }
    if (!app) {
        const file = await ask<string>("missing");
        if (file) app = await detect(file, signal);
    }
    if (!app || !/^20\d\d$/.test(app.year)) throw new SketchupError("未检测到可用的 SketchUp 桌面版，请安装或选择正确的程序。");
    const { file, year } = app;
    const base = windows ? process.env.APPDATA! : join(homedir(), "Library/Application Support");
    const plugins = join(base, windows ? "SketchUp" : "", `SketchUp ${year}`, "SketchUp/Plugins");
    const installed = join(sketchupRoot, `extension-${year}.json`);
    const { launch, updated } = await prepareSketchupExtension(plugins, installed, () => ask<boolean>("install", { name: year }), signal, status);
    if (updated && app.pid) throw new SketchupError("扩展已安装。请保存工作并重启 SketchUp，按提示启用「无限画布 SketchUp」后在原对话继续。", "extension");
    await writeDiskJson(preferred, { file, year });
    if (app.welcome) throw new SketchupError("SketchUp 正停在欢迎页，请退出 SketchUp 后重试，或选择模板进入建模界面后在原对话继续。");
    const startupFile = windows && !app.pid ? await prepareLaunch(year) : undefined;
    const startup = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    let pid = app.pid;
    if (!pid) {
        status("正在启动 SketchUp");
        startup.throwIfAborted();
        if (startupFile) {
            const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(INFINITE_CANVAS_|ELECTRON_|NODE_OPTIONS$|NODE_CHANNEL_|CODEX_)/i.test(key)));
            const child = spawn(file, [startupFile], { detached: true, stdio: "ignore", env });
            await once(child, "spawn", { signal: startup });
            child.unref();
            pid = child.pid;
        } else {
            await run("/usr/bin/open", [file], { signal: startup });
            while (!pid) {
                await delay(250, undefined, { signal: startup });
                const running = await detect(file, startup);
                if (running?.file === file) pid = running.pid;
            }
        }
    }
    if (!pid) throw new SketchupError("无法启动 SketchUp");
    status("正在连接");
    // 在原有轮询中同时检查目标进程，只等待连接文件，不重发模型操作。
    const endpoint = join(sketchupRoot, `instance-${pid}.json`);
    while (!await exists(endpoint)) {
        try { process.kill(pid, 0); }
        catch { throw new SketchupError("SketchUp 在连接完成前已退出，请检查启动提示后重试。", "connection", true); }
        try { await delay(250, undefined, { signal: startup }); }
        catch {
            signal.throwIfAborted();
            throw new SketchupError("SketchUp 未加载连接扩展，请检查欢迎页、授权提示和「无限画布 SketchUp」扩展状态。", "extension");
        }
    }
    const ready = await client.connect(launch, pid, startup);
    return { ...ready, launched: !!startupFile };
}
