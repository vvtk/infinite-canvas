import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { downloadUrls, matches, sources } from './manifest.mjs';

export async function request(url, offset, signal) {
    const visited = new Set();
    const headers = { 'Accept-Encoding': 'identity' };
    if (offset) headers.Range = `bytes=${offset}-`;
    const allowed = new URL(url).hostname === 'github.com' ? ['release-assets.githubusercontent.com', 'objects.githubusercontent.com'] :
        new URL(url).hostname === 'gitee.com' ? ['gitee.com', 'gitee.cn', 'giteeusercontent.com'] : [];
    while (!visited.has(url)) {
        visited.add(url);
        const response = await fetch(url, { headers, signal, redirect: 'manual', cache: 'no-store' });
        if (![301, 302, 303, 307, 308].includes(response.status)) return response;
        await response.body?.cancel();
        const next = new URL(response.headers.get('location'), url);
        if (next.protocol !== 'https:' || next.port || next.username || next.password || !allowed.some(host => next.hostname === host || next.hostname.endsWith(`.${host}`))) break;
        url = next.href;
    }
    throw Error('下载地址异常');
}

export async function download(file, path, signal, send) {
    await mkdir(dirname(path), { recursive: true });
    const partial = `${path}.${file.sha256}.part`;
    const sites = Object.keys(sources).slice(-file.mirrors.length);
    if (file.cdn) sites.unshift('Cloudflare CDN');
    let reset = false;
    try {
        for (const [index, url] of downloadUrls(file).entries()) {
            signal.throwIfAborted();
            const controller = new AbortController();
            const active = AbortSignal.any([signal, controller.signal]);
            let received = (await stat(partial).catch(() => null))?.size ?? 0;
            if (received >= file.size) {
                if (received === file.size && await matches(partial, file)) return await rename(partial, path);
                await rm(partial, { force: true });
                received = 0;
                reset = true;
            }
            let previous = received;
            let speed = 0;
            let timestamp = performance.now();
            let timeout;
            const refresh = () => {
                clearTimeout(timeout);
                timeout = setTimeout(() => controller.abort(), 30000);
            };
            const tick = setInterval(() => {
                const now = performance.now();
                const sample = (received - previous) * 1000 / (now - timestamp);
                speed = speed && sample ? speed * 0.7 + sample * 0.3 : sample;
                send({ received, speed, waiting: !sample });
                previous = received;
                timestamp = now;
            }, 1000);
            refresh();
            send({ status: 'downloading', site: sites[index], received, speed: 0, waiting: false, reset });
            try {
                const response = await request(url, received, active);
                if (response.status === 206 && received) {
                    if (response.headers.get('content-range') !== `bytes ${received}-${file.size - 1}/${file.size}`) continue;
                } else if (response.status === 200) {
                    if (received) {
                        received = previous = 0;
                        reset = true;
                        send({ received, reset, speed: 0 });
                    }
                } else continue;
                const length = response.headers.get('content-length');
                if (length && Number(length) !== file.size - received) continue;
                await pipeline(response.body, async function* (stream) {
                    for await (const chunk of stream) {
                        refresh();
                        received += chunk.length;
                        if (received > file.size) throw Error('文件过大');
                        yield chunk;
                    }
                }, createWriteStream(partial, { flags: received ? 'a' : 'w' }), { signal: active });
                clearTimeout(timeout);
                clearInterval(tick);
                if (received !== file.size) continue;
                send({ status: 'verifying', received, speed: 0, waiting: false });
                if (await matches(partial, file)) {
                    signal.throwIfAborted();
                    return await rename(partial, path);
                }
                await rm(partial, { force: true });
                reset = true;
            } catch (error) {
                if (signal.aborted || ['ENOSPC', 'EACCES', 'EPERM'].includes(error.code)) throw error;
            } finally {
                clearTimeout(timeout);
                clearInterval(tick);
                controller.abort();
            }
        }
        throw Error('安装包下载或校验失败');
    } finally {
        if (signal.aborted) await rm(partial, { force: true });
    }
}
