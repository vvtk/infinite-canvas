import { app, shell } from 'electron';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import semver from 'semver';
import { download, request } from './download.mjs';
import { filename, matches, sources, validate } from './manifest.mjs';

const platform = `${process.platform}-${process.arch}`;
async function latest() {
    let missing = 0;
    for (const base of Object.values(sources)) {
        try {
            const response = await request(`${base}/latest.json`, 0, AbortSignal.timeout(8000));
            if (response.ok) return validate(await response.json());
            if (response.status === 404) missing++;
            await response.body?.cancel();
        } catch { /* 尝试下一条独立发行线路。 */ }
    }
    if (missing === Object.keys(sources).length) return null;
    throw Error('无法获取可信的更新信息，请稍后重试。');
}

export function connectUpdates(window, local, tray, closeForInstall) {
    const contents = window.webContents;
    const skipped = join(app.getPath('userData'), 'skipped-version');
    const updates = join(app.getPath('userData'), 'updates');
    const attempted = join(updates, 'installing-version');
    const windowsInstaller = app.isPackaged && platform === 'win32-x64' &&
        existsSync(join(dirname(process.execPath), `Uninstall ${basename(process.execPath)}`));
    let task;
    const path = () => join(updates, filename(release.version, platform));
    let started = false;
    let release;
    let state = { status: 'idle', open: false, packaged: app.isPackaged, platform, windowsInstaller };
    function send(patch) {
        state = { ...state, ...patch };
        if (contents.isDestroyed() || !local(contents.getURL())) return;
        contents.send('canvas:update-state', state);
        const progress = state.status === 'downloading' ? state.received / state.size : -1;
        window.setProgressBar(progress);
        tray?.(progress >= 0 ? `正在下载更新 ${Math.floor(progress * 100)}%` : ({
            verifying: '正在校验安装包…', ready: state.installOnExit ? '退出时自动更新' : '更新已准备就绪', failed: '更新下载失败',
        })[state.status], () => send({ open: true }));
    }
    async function check(manual) {
        if (task || ['ready', 'failed', 'verifying'].includes(state.status)) return send({ open: true });
        if (state.status === 'checking') return send({ open: manual || state.open });
        send({ status: 'checking', open: manual, version: undefined, error: undefined, installOnExit: false });
        release = await latest();
        if (!release) return send({ status: 'unpublished' });
        if (!semver.gt(release.version, app.getVersion())) return send({ status: 'current' });
        const file = release.platforms[platform];
        if (!file) return send({ status: 'error', error: '此版本暂未提供适用于当前设备的安装包。' });
        const skip = await readFile(skipped, 'utf8').catch(() => '');
        const { version, changelog, publishedAt } = release;
        if (!manual && skip === version && !state.open) return send({ status: 'idle' });
        const ready = app.isPackaged && await matches(path(), file).catch(() => false);
        const interrupted = windowsInstaller && (await readFile(attempted, 'utf8').catch(() => '')) === version;
        const installOnExit = windowsInstaller && !interrupted && skip !== version;
        const background = !manual && installOnExit;
        send({ status: ready ? 'ready' : 'available', open: state.open || (!manual && !background && !dismissed),
            version, publishedAt, changelog, size: file.size, signed: file.signed, installOnExit,
            error: interrupted ? '上次自动安装未完成，请重试或手动打开安装包。' : undefined });
        if (background && !ready && !window.isDestroyed()) return action('download');
    }
    async function install(restart) {
        const installer = path();
        const file = release.platforms[platform];
        if (windowsInstaller) {
            // 如果下次仍运行旧版，交由用户处理，避免每次退出重复安装。
            await writeFile(attempted, release.version);
        }
        if (!await matches(installer, file)) throw Error('安装包已变化');
        if (!windowsInstaller) {
            if (!file.signed) return shell.showItemInFolder(installer);
            if (await shell.openPath(installer)) throw Error('系统无法打开安装包');
            return;
        }
        const args = ['/S', '--updated'];
        if (restart) args.push('--force-run');
        const child = spawn(installer, args, { detached: true, stdio: 'ignore', cwd: updates });
        await once(child, 'spawn');
        child.unref();
    }
    let dismissed = false;
    async function action(name) {
        if (name === 'subscribe') {
            send({});
            if (started || !app.isPackaged) return;
            started = true;
            if (windowsInstaller) void rm(join(updates, filename(`v${app.getVersion()}`, platform)), { force: true }).catch(() => {});
            return check(false);
        }
        if (name === 'close') {
            dismissed = true;
            return send({ open: false });
        }
        if (name === 'check') return check(true);
        if (name === 'recheck' && state.status === 'failed') {
            send({ status: 'idle' });
            return check(true);
        }
        if (name === 'cancel' && state.status === 'downloading') return task?.abort();
        if ((name === 'install' || (windowsInstaller && name === 'show')) && state.status === 'ready' && app.isPackaged) {
            const file = release.platforms[platform];
            const installer = path();
            send({ status: 'verifying' });
            if (!await matches(installer, file).catch(() => false)) {
                return send({ status: 'failed', error: '安装包已变化，请重新下载。' });
            }
            if (window.isDestroyed()) return;
            send({ status: 'ready' });
            if (name === 'show') return shell.showItemInFolder(installer);
            closeForInstall(() => install(true));
            return;
        }
        if (name === 'download' && app.isPackaged && !task && ['available', 'failed'].includes(state.status)) {
            task = new AbortController();
            send({ status: 'downloading', error: undefined, received: 0, speed: 0, waiting: false, reset: false });
            try {
                await download(release.platforms[platform], path(), task.signal, send);
                send({ status: task.signal.aborted ? 'available' : 'ready' });
            } catch (error) {
                if (task.signal.aborted) send({ status: 'available' });
                else send({ status: 'failed', error: error.code === 'ENOSPC' ? '磁盘空间不足。' : '安装包下载或校验失败，请重试。' });
            } finally { task = undefined; }
            return;
        }
        if (name === 'skip' && (state.status === 'available' || (windowsInstaller && state.status === 'ready'))) {
            const version = release.version;
            send({ installOnExit: false, status: 'idle', open: false });
            await writeFile(skipped, version);
        }
    }
    contents.ipc.on('canvas:update', (event, name) => {
        if (event.senderFrame !== contents.mainFrame || !local(contents.getURL())) return;
        action(name).catch(() => send({ status: 'error', error: '无法获取可信的更新信息，请稍后重试。' }));
    });
    return () => state.status === 'ready' && state.installOnExit ? () => install(false) : undefined;
}
