import { existsSync, openAsBlob, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { AwsClient } from 'aws4fetch';
import { protect } from '../../../scripts/desktop/sign.mjs';
import { cdnOrigin, filename, matches, packageFiles, validate } from '../update/manifest.mjs';
import { checkFile } from './sources.mjs';

const bucket = 'https://147fe6441ac4b1cc752af9ea002a9f84.r2.cloudflarestorage.com/llmroamcanvasrelease';

export async function connectR2(backfill = false) {
    const config = join(process.env.LOCALAPPDATA, 'InfiniteCanvasRelease', 'r2.dpapi');
    if (!existsSync(config)) {
        if (backfill) throw Error('请先运行 pnpm release:desktop:r2:setup 配置 R2 密钥和 CDN 域名');
        console.log('未配置 R2，使用原发行线路');
        return;
    }
    const { accessKeyId, secretAccessKey, origin } = JSON.parse(protect('Unprotect', readFileSync(config)).toString('utf8'));
    const managed = /^https:\/\/pub-[0-9a-f]+\.r2\.dev$/.test(origin);
    if (!managed && origin !== cdnOrigin) throw Error(`R2 下载域名必须为 ${cdnOrigin}`);
    if (managed && !backfill) {
        console.log('R2 仅配置了开发域名，正式发行沿用原线路，绑定自定义域名后再启用 CDN');
        return;
    }
    const client = new AwsClient({ accessKeyId, secretAccessKey, region: 'auto', service: 's3' });
    const request = async (url, init) => fetch(await client.sign(url, { ...init, redirect: 'error' }));
    const check = await request(`${bucket}/`, { method: 'HEAD' });
    if (!check.ok) throw Error(`R2 存储桶访问失败 HTTP ${check.status}`);
    console.log('R2 存储桶可访问，下载域名', origin);
    return async (version, platform, path, file) => {
        const name = file.packageName ?? filename(version, platform, file.zip === true);
        const key = `${version}/${name}`;
        const url = `${bucket}/${key}`;
        const head = await request(url, { method: 'HEAD' });
        if (head.status === 404) {
            console.log('正在上传 R2', key);
            const result = await request(url, {
                method: 'PUT', body: await openAsBlob(path),
                headers: {
                    'If-None-Match': '*', 'X-Amz-Content-Sha256': file.sha256,
                    'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${name}"`,
                    'Cache-Control': 'public, immutable',
                },
            });
            if (!result.ok) throw Error(`R2 上传 ${name} 失败 HTTP ${result.status}`);
        } else if (!head.ok || Number(head.headers.get('content-length')) !== file.size) {
            throw Error(`R2 对象 ${name} 不可读取或大小不符，未覆盖 HTTP ${head.status}`);
        }
        const cdn = `${origin}/${key}`;
        console.log('正在匿名下载并校验', cdn);
        await checkFile(cdn, { ...file, cdn });
        return cdn;
    };
}

export async function backfillR2(output) {
    const { version, platforms: files } = validate(JSON.parse(readFileSync(join(output, 'latest.json'), 'utf8')));
    const packages = [...packageFiles(files)].map(({ platform, zip, file }) => ({ platform, file, path: join(output, filename(version, platform, zip)) }));
    for (const { path, file } of packages) if (!await matches(path, file)) throw Error(`${path} 与已签名的安装包不符`);
    console.log(`${version} 本地安装包与签名清单一致`);
    const upload = await connectR2(true);
    for (const { platform, path, file } of packages) await upload(version, platform, path, { ...file, packageName: basename(path) });
}
