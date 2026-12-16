import { app, shell } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import semver from 'semver';
import { download } from './download.mjs';
import { filename, matches, sources, validate } from './manifest.mjs';

const platform = `${process.platform}-${process.arch}`;
async function latest() {
    let missing = 0;
    for (const base of Object.values(sources)) {
        try {
            const response = await fetch(`${base}/latest.json`, { redirect: 'error', signal: AbortSignal.timeout(8000), cache: 'no-store' });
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
    let task;
    const path = () => join(app.getPath('userData'), 'updates', filename(release.version, platform));
    let started = false;
    let release;
    let state = { status: 'idle', open: false, packaged: app.isPackaged, platform };
    function send(patch) {
        state = { ...state, ...patch };
        if (contents.isDestroyed() || !local(contents.getURL())) return;
        contents.send('canvas:update-state', state);
        const progress = state.status === 'downloading' ? state.received / state.size : -1;
        window.setProgressBar(progress);
        tray?.(progress >= 0 ? `正在下载更新 ${Math.floor(progress * 100)}%` : ({
            verifying: '正在校验安装包…', ready: '更新已准备就绪', failed: '更新下载失败',
        })[state.status], () => send({ open: true }));
    }
    async function check(manual) {
        if (task || ['ready', 'failed', 'verifying'].includes(state.status)) return send({ open: true });
        if (state.status === 'checking') return send({ open: manual || state.open });
        send({ status: 'checking', open: manual, version: undefined, error: undefined });
        release = await latest();
        if (!release) return send({ status: 'unpublished' });
        if (!semver.gt(release.version, app.getVersion())) return send({ status: 'current' });
        const file = release.platforms[platform];
        if (!file) return send({ status: 'error', error: '此版本暂未提供适用于当前设备的安装包。' });
        const skip = await readFile(skipped, 'utf8').catch(() => '');
        const { version, changelog, publishedAt } = release;
        const ready = app.isPackaged && await matches(path(), file).catch(() => false);
        send({ status: ready ? 'ready' : 'available', open: state.open || (!manual && skip !== version && !dismissed),
            version, publishedAt, changelog, size: file.size, signed: file.signed });
    }
    let dismissed = false;
    async function action(name) {
        if (name === 'subscribe') {
            send({});
            if (started || !app.isPackaged) return;
            started = true;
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
        if (name === 'install' && state.status === 'ready' && app.isPackaged) {
            const file = release.platforms[platform];
            const installer = path();
            send({ status: 'verifying' });
            if (!await matches(installer, file).catch(() => false)) {
                return send({ status: 'failed', error: '安装包已变化，请重新下载。' });
            }
            if (window.isDestroyed()) return;
            send({ status: 'ready' });
            closeForInstall(async () => {
                if (!await matches(installer, file)) throw Error('安装包已变化');
                if (!file.signed) return shell.showItemInFolder(installer);
                if (await shell.openPath(installer)) throw Error('系统无法打开安装包');
            });
            return;
        }
        if (name === 'download' && app.isPackaged && !task && ['available', 'failed'].includes(state.status)) {
            task = new AbortController();
            send({ status: 'downloading', error: undefined, received: 0, speed: 0, waiting: false, reset: false });
            try {
                await download(release.platforms[platform], path(), task.signal, send);
                send({ status: 'ready' });
            } catch (error) {
                if (task.signal.aborted) send({ status: 'available' });
                else send({ status: 'failed', error: error.code === 'ENOSPC' ? '磁盘空间不足。' : '安装包下载或校验失败，请重试。' });
            } finally { task = undefined; }
            return;
        }
        if (name === 'skip' && state.status === 'available') {
            const version = release.version;
            await writeFile(skipped, version);
            if (state.status === 'available' && state.version === version) send({ open: false });
        }
    }
    contents.ipc.on('canvas:update', (event, name) => {
        if (event.senderFrame !== contents.mainFrame || !local(contents.getURL())) return;
        action(name).catch(() => send({ status: 'error', error: '无法获取可信的更新信息，请稍后重试。' }));
    });
}
