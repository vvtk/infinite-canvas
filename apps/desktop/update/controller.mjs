import { app } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import semver from 'semver';
import { sources, validate } from './manifest.mjs';

const platform = `${process.platform}-${process.arch}`;
async function latest() {
    for (const base of Object.values(sources)) {
        try {
            const response = await fetch(`${base}/latest.json`, { redirect: 'error', signal: AbortSignal.timeout(8000), cache: 'no-store' });
            if (response.ok) return validate(await response.json());
        } catch { /* 尝试下一条独立发行线路。 */ }
    }
    throw Error('无法获取可信的更新信息，请稍后重试。');
}

export function connectUpdates(window, local) {
    const contents = window.webContents;
    const skipped = join(app.getPath('userData'), 'skipped-version');
    let started = false;
    let release;
    let state = { status: 'idle', open: false, packaged: app.isPackaged, platform };
    function send(patch) {
        state = { ...state, ...patch };
        if (!contents.isDestroyed() && local(contents.getURL())) contents.send('canvas:update-state', state);
    }
    async function check(manual) {
        if (state.status === 'checking') return send({ open: manual || state.open });
        send({ status: 'checking', open: manual, version: undefined, error: undefined });
        release = await latest();
        if (!semver.gt(release.version, app.getVersion())) return send({ status: 'current' });
        const file = release.platforms[platform];
        if (!file) throw Error('此版本暂未提供适用于当前设备的安装包。');
        const skip = await readFile(skipped, 'utf8').catch(() => '');
        const { version, changelog, publishedAt } = release;
        send({ status: 'available', open: state.open || (!manual && skip !== version && !dismissed),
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
        if (name === 'skip' && state.status === 'available') {
            await writeFile(skipped, release.version);
            send({ open: false });
        }
    }
    contents.ipc.on('canvas:update', (event, name) => {
        if (event.senderFrame !== contents.mainFrame || !local(contents.getURL())) return;
        action(name).catch(() => send({ status: 'error', error: '无法获取可信的更新信息，请稍后重试。' }));
    });
}
