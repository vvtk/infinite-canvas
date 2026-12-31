import { execFileSync } from 'node:child_process';
import { openAsBlob, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { request } from '../update/download.mjs';
import { digest, downloadUrls, mirrors, official, repo, sources, validate } from '../update/manifest.mjs';

export const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
export const source = 'vvtk/infinite-canvas';
const directory = '/opt/1panel/www/sites/canvas.llmroam.com/index/desktop-updates';
const ssh = command => execFileSync('ssh', ['-o', 'BatchMode=yes', 'canvas', `cd ${directory} && ${command}`], { encoding: 'utf8' }).trim();
const tokens = new Map();
function auth(host) {
    if (!tokens.has(host)) {
        const key = host === 'github.com' ? 'GITHUB_TOKEN' : 'GITEE_TOKEN';
        const token = process.env[key] || execFileSync('git', ['-c', 'credential.interactive=false', 'credential', 'fill'], {
            input: `protocol=https\nhost=${host}\nusername=vvtk\n\n`, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        }).match(/^password=(.+)/m)?.[1];
        if (!token) throw Error(`缺少 ${key}`);
        tokens.set(host, token);
    }
    return `token ${tokens.get(host)}`;
}
export async function api(path, { method = 'GET', data, upload, optional, artifact } = {}) {
    const gitee = path.startsWith('gitee:');
    const url = gitee ? `https://gitee.com/api/v5/repos/${repo}${path.slice(6)}` :
        `https://${upload && !artifact ? 'uploads' : 'api'}.github.com/repos/${path}`;
    const headers = { Authorization: auth(gitee ? 'gitee.com' : 'github.com') };
    let body;
    if (data) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(data);
    } else if (upload) {
        const blob = await openAsBlob(upload);
        if (gitee) {
            body = new FormData();
            body.append('file', blob, basename(upload));
        } else {
            headers['Content-Type'] = 'application/octet-stream';
            body = blob;
        }
    }
    const response = await fetch(url, { method, headers, body, redirect: 'manual' });
    if (optional && response.status === 404) return null;
    if (artifact && response.status === 302) {
        const link = new URL(response.headers.get('location'));
        if (link.protocol !== 'https:') throw Error('构建产物地址异常');
        const result = await fetch(link);
        if (!result.ok) throw Error(`构建产物下载失败 ${result.status}`);
        return result.body;
    }
    if (!response.ok) throw Error(`${method} ${path} HTTP ${response.status}`);
    if (response.status === 204 || response.headers.get('content-length') === '0') return null;
    return response.json();
}
export async function preflight(rollback) {
    if (git('remote', 'get-url', '--push', 'origin').replace(/\.git$/, '') !== `https://github.com/${source}`) throw Error('请核实 origin 推送地址');
    const checks = await Promise.allSettled([
        api(source).then(info => { if (!info.permissions.push) throw Error('无构建分支权限'); }),
        api(`${source}/actions/permissions`).then(info => { if (!info.enabled) throw Error('Actions 未启用'); }),
        api(repo).then(info => { if (info.private || !info.permissions.push || info.default_branch !== 'main') throw Error('GitHub 发行权限或分支异常'); }),
        api('gitee:').then(info => { if (info.private || !info.permission.push || info.default_branch !== 'master') throw Error('Gitee 发行权限或分支异常'); }),
        fetch(`${official}/health.txt`, { headers: { Range: 'bytes=0-6' } }).then(async r => {
            if (r.status !== 206 || await r.text() !== 'desktop') throw Error('官方目录未支持 Range');
            ssh('test -w .');
        }),
    ]);
    const errors = checks.filter(r => r.status === 'rejected').map(r => r.reason.message);
    if (errors.length) throw Error(errors.join('\n'));
    const win = process.env.WIN_CSC_LINK || process.env.CSC_LINK || process.env.WIN_CERT_SHA1;
    console.log('Windows 系统签名', win ? '已配置，安装包生成后验证' : '未配置，Windows 可能提示确认');
    if (!rollback) {
        const { secrets } = await api(`${source}/actions/secrets?per_page=100`);
        const names = new Set(secrets.map(item => item.name));
        const missing = ['MAC_CSC_LINK', 'MAC_CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'].filter(key => !names.has(key));
        if (missing.length) throw Error(`缺少 Mac 签名或公证配置：${missing.join('、')}`);
    }
    console.log('构建仓库、Actions、发行仓库及官方目录检查通过');
}
export async function checkFile(url, file) {
    const response = await request(url, 0);
    if (response.status !== 200 || !response.url.startsWith('https://')) throw Error(`${url} HTTP ${response.status}`);
    const info = await digest(response.body);
    if (info.size !== file.size || info.sha256 !== file.sha256) throw Error(`${url} 匿名下载摘要不符`);
    if (url === file.cdn) {
        const range = await request(url, file.size - 1);
        const expected = `bytes ${file.size - 1}-${file.size - 1}/${file.size}`;
        if (range.status !== 206 || range.headers.get('content-range') !== expected) {
            await range.body?.cancel();
            throw Error(`${url} 不支持断点续传`);
        }
        if ((await range.arrayBuffer()).byteLength !== 1) throw Error(`${url} Range 长度异常`);
        console.log('CDN Range 206，缓存状态', range.headers.get('cf-cache-status') ?? '未知');
    }
    console.log(`${info.size} 字节，校验通过 ${url}`);
}
export async function verifyAssets(doc) {
    const data = validate(doc);
    for (const platform of Object.keys(data.platforms)) {
        const file = data.platforms[platform];
        for (const url of downloadUrls(file)) await checkFile(url, file);
    }
}
export async function verifyOnline(expected) {
    let signature = expected?.signature;
    const urls = new Map();
    const errors = [];
    for (const base of Object.values(sources)) {
        try {
            const r = await request(`${base}/latest.json`, 0, AbortSignal.timeout(8000));
            if (!r.ok) throw Error(`HTTP ${r.status}`);
            const doc = await r.json();
            const data = validate(doc);
            signature ??= doc.signature;
            if (signature !== doc.signature) throw Error('各源清单不一致');
            if (!expected) for (const file of Object.values(data.platforms)) for (const url of downloadUrls(file)) urls.set(url, file);
            console.log(base, data.version);
        } catch (e) { errors.push(`${base} ${e.message}`); }
    }
    for (const [url, file] of urls) await checkFile(url, file).catch(e => errors.push(e.message));
    if (errors.length) throw Error(errors.join('\n'));
}
function remoteCopy(file, dest, immutable) {
    if (!/^(?:versions\/|v\d+\.\d+\.\d+\/)?[\w.-]+$/.test(dest) || dest.includes('..')) throw Error('发行路径无效');
    const tmp = `${dest}.upload`;
    if (dest.includes('/')) ssh(`mkdir -p ${dest.split('/')[0]}`);
    if (immutable && ssh(`if test -f ${dest}; then echo yes; fi`)) {
        if (dest.startsWith('versions/') && ssh(`cat ${dest}`) !== readFileSync(file, 'utf8')) throw Error(`${dest} 已发布，不能覆盖`);
        return;
    }
    execFileSync('scp', ['-o', 'BatchMode=yes', file, `canvas:${directory}/${tmp}`], { stdio: 'inherit' });
    ssh(`chmod 644 ${tmp} && mv ${immutable ? '-n' : '-f'} ${tmp} ${dest}`);
}
export async function publishAsset(site, state, path, file) {
    const name = basename(path);
    const { version, notes } = state;
    if (site === '官方服务器') remoteCopy(path, `${version}/${name}`, true);
    else {
        const gitee = site === 'Gitee';
        const base = `${gitee ? 'gitee:' : repo}/releases`;
        const release = await api(`${base}/tags/${version}`, { optional: true }) ?? await api(base, { method: 'POST', data: {
            tag_name: version, name: `无限画布 ${version}`, body: notes, target_commitish: gitee ? 'master' : 'main', prerelease: false,
        } });
        const target = `${base}/${release.id}/${gitee ? 'attach_files' : 'assets'}`;
        const assets = gitee ? await api(target) : release.assets;
        if (!assets.some(asset => (asset.name ?? asset.file_name) === name)) {
            await api(gitee ? target : `${target}?name=${name}`, { method: 'POST', upload: path });
        }
    }
    const url = mirrors(version, file.platform)[site];
    await checkFile(url, file);
    return url;
}
export async function publishText(dest, path) {
    const content = readFileSync(path).toString('base64');
    const immutable = dest.startsWith('versions/');
    remoteCopy(path, dest, immutable);
    for (const base of [repo, 'gitee:']) {
        const url = `${base}/contents/${dest}`;
        const result = await api(url, { optional: true });
        // Gitee 查询不存在的文件时可能返回空目录列表。
        const old = Array.isArray(result) && !result.length ? null : result;
        if (old?.content?.replace(/\s/g, '') === content) continue;
        if (old && immutable) throw Error(`${dest} 已发布，不能覆盖`);
        await api(url, { method: old || base === repo ? 'PUT' : 'POST', data: {
            message: `chore(release): 更新 ${dest}`, content, sha: old?.sha,
        } });
    }
}
