import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveInstalledBinary } from 'pnpm/native-binary.mjs';
import { digest, filename, platforms } from './update/manifest.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const pkg = JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8'));
const version = (await readFile(join(root, 'VERSION'), 'utf8')).trim();
if (`v${pkg.version}` !== version) throw Error('请先统一桌面版与 VERSION 版本号');
const temporary = await mkdtemp(join(tmpdir(), 'infinite-canvas-desktop-'));
const output = fileURLToPath(new URL('dist/', import.meta.url));
const appId = 'com.infinitecanvas.desktop';
const electronVersion = pkg.devDependencies.electron;
const productName = pkg.productName;
const semverDir = dirname(fileURLToPath(import.meta.resolve('semver')));

async function copyRuntime(path, archived = false) {
    if (!archived) await cp(semverDir, join(path, 'node_modules/semver'), { recursive: true, dereference: true });
    // Windows 工作区的 pnpm 链接含绝对路径，发行目录需要可移动的独立依赖。
    execFileSync(resolveInstalledBinary(), ['--filter', '@basketikun/infinite-canvas', 'deploy', '--prod', '--ignore-scripts', '--node-linker=hoisted', join(path, 'cli')], { cwd: root, stdio: 'inherit' });
}

async function installer() {
    const { build, Platform, archFromString } = await import('electron-builder');
    const arch = process.platform === 'darwin' ? process.env.TARGET_ARCH || process.arch : process.arch;
    const platform = `${process.platform}-${arch}`;
    if (!platforms.includes(platform)) throw Error(`不支持 ${platform}`);
    const mac = process.platform === 'darwin';
    const installCheck = join(temporary, 'verify-install.nsh');
    const artifactName = filename(version, platform);
    const signed = Boolean(mac ? process.env.CSC_LINK : process.env.WIN_CSC_LINK || process.env.CSC_LINK || process.env.WIN_CERT_SHA1);
    if (!signed) process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
    if (mac && !signed) delete process.env.CSC_LINK;
    let macApp;
    await build({
        projectDir: temporary, publish: 'never',
        targets: Platform.current().createTarget([mac ? 'dmg' : 'nsis'], archFromString(arch)),
        config: {
            appId, productName, electronVersion, artifactName, directories: { output },
            asar: !mac, npmRebuild: false, forceCodeSigning: signed,
            win: {
                executableName: productName, signtoolOptions: { certificateSha1: process.env.WIN_CERT_SHA1 },
                // 主入口、更新器、验签公钥和 semver 一起替换，外部进程仍使用真实文件。
                files: ['**/*', { from: semverDir, to: 'node_modules/semver' }],
                asarUnpack: ['autocad/**/*', 'sketchup/**/*', 'native_receipt.py'],
            },
            nsis: { oneClick: false, perMachine: false, deleteAppDataOnUninstall: false, include: installCheck },
            mac: { extendInfo: { NSAppleEventsUsageDescription: '在您选择图纸后，允许工作台通过系统事件操作 AutoCAD 工作副本。' }, identity: signed ? undefined : '-', notarize: signed, hardenedRuntime: signed },
            afterPack: async ({ appOutDir }) => {
                if (mac) {
                    macApp = join(appOutDir, `${productName}.app`);
                    return copyRuntime(join(macApp, 'Contents/Resources/app'));
                }
                const archive = join(appOutDir, 'resources/app.asar');
                await copyRuntime(`${archive}.unpacked`, true);
                const { sha256 } = await digest(createReadStream(archive));
                const check = await readFile(new URL('verify-install.nsh', import.meta.url), 'utf8');
                await writeFile(installCheck, `\uFEFF!define CANVAS_ASAR_SHA256 "${sha256}"\n${check}`);
            },
        },
    });
    const path = join(output, artifactName);
    if (mac) {
        execFileSync('codesign', ['--verify', '--deep', '--strict', macApp]);
        if (signed) execFileSync('spctl', ['--assess', '--type', 'execute', macApp]);
    } else if (signed) {
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
            'if ((Get-AuthenticodeSignature -LiteralPath $env:CANVAS_INSTALLER).Status -ne "Valid") { exit 1 }'],
            { env: { ...process.env, CANVAS_INSTALLER: path }, windowsHide: true });
    }
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const info = { version, platform, commit, signed, ...await digest(createReadStream(path)) };
    await writeFile(`${path}.json`, JSON.stringify(info));
}

try {
    for (const file of ['main.mjs', 'cloud.mjs', 'workbench.mjs', 'tray.png', 'preload.cjs', 'autocad', 'sketchup', 'native_receipt.py', 'update', 'splash']) {
        await cp(new URL(file, import.meta.url), join(temporary, file), {
            recursive: true,
            filter: path => process.platform === 'darwin' || !/[/\\]blank\.(dwg|skp)$/.test(path),
        });
    }
    await cp(join(root, 'packages/workbench/public/logo.svg'), join(temporary, 'splash/logo.svg'));
    await writeFile(join(temporary, 'package.json'), JSON.stringify({ name: 'infinite-canvas', productName, version: pkg.version, type: 'module', main: 'main.mjs', author: 'LLMRoam', description: '无限画布桌面工作台' }));
    if (process.argv.includes('--installer')) await installer();
    else {
        const { packager } = await import('@electron/packager');
        await packager({ dir: temporary, out: output, name: productName, appBundleId: appId, electronVersion,
            asar: false, prune: false, overwrite: true, afterCopy: [({ buildPath }) => copyRuntime(buildPath)] });
    }
} finally {
    await rm(temporary, { recursive: true, force: true });
}
