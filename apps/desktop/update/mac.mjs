import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { access, open } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { digest } from './manifest.mjs';

export async function checkMacApp() {
    const bundle = resolve(process.execPath, '../../..');
    if (bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/')) throw Error('请先将应用复制到「应用程序」，从那里启动后再更新。');
    if (dirname(bundle) !== '/Applications') throw Error('请从「应用程序」中的无限画布启动更新。');
    try {
        await access(dirname(bundle), constants.W_OK);
        await access(bundle, constants.W_OK);
    } catch { throw Error('应用目录不可写，请使用有权限的账户或通过 DMG 恢复安装。'); }
    try {
        await promisify(execFile)('/usr/bin/codesign', ['--verify', '--strict', '-R',
            '=identifier "com.infinitecanvas.desktop" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists', bundle]);
    } catch { throw Error('当前应用未通过 Developer ID 签名校验，请用正式 DMG 重新安装。'); }
}

// Squirrel 下载完成后可能在下次退出时直接安装，只在工作台和 CLI 安全退出后才交接。
export async function stageMacUpdate(updater, path, { size, sha256 }, version) {
    const archive = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const token = `/${randomUUID()}`;
    let origin;
    const server = createServer((req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        if (!['GET', 'HEAD'].includes(req.method) || `http://${req.headers.host}` !== origin) return res.writeHead(403).end();
        if (req.url === token) {
            res.setHeader('Content-Type', 'application/json');
            return res.end(JSON.stringify({ url: `${origin}${token}.zip`, name: version, size, sha256 }));
        }
        if (req.url !== `${token}.zip`) return res.writeHead(404).end();
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': size });
        if (req.method === 'HEAD') return res.end();
        void pipeline(archive.createReadStream({ start: 0, autoClose: false }), res).catch(() => res.destroy());
    });
    const events = new AbortController();
    try {
        const actual = await digest(archive.createReadStream({ start: 0, autoClose: false }));
        if (actual.size !== size || actual.sha256 !== sha256) throw Error('更新包已变化，请重新下载。');
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        origin = `http://127.0.0.1:${server.address().port}`;
        const { signal } = events;
        const result = Promise.race([
            once(updater, 'update-downloaded', { signal }),
            once(updater, 'update-not-available', { signal }).then(() => { throw Error('未找到更新'); }),
        ]);
        try {
            updater.setFeedURL({ url: origin + token });
            updater.checkForUpdates();
            await result;
        } catch {
            result.catch(() => {});
            throw Error('Mac 未能准备更新，请检查新旧应用的签名团队、磁盘空间和安装位置。');
        }
        return () => updater.quitAndInstall();
    } finally {
        events.abort();
        server.close();
        server.closeAllConnections();
        await archive.close();
    }
}
