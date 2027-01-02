import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { resolveInstalledBinary } from 'pnpm/native-binary.mjs';
import extract from '@electron-internal/extract-zip';
import semver from 'semver';
import { loadSigner } from '../../../scripts/desktop/sign.mjs';
import { filename, platforms, packageFiles, matches, sources, validate, validateMinimum } from '../update/manifest.mjs';
import { backfillR2, connectR2 } from './r2.mjs';
import { api, git, source, preflight, publishAsset, publishText, verifyAssets, verifyOnline } from './sources.mjs';

const [command = 'publish', target] = process.argv.slice(2);
const output = join(process.cwd(), 'apps/desktop/dist');
const record = join(output, 'release.json');
const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const json = path => JSON.parse(read(path));
const pkgFile = 'apps/desktop/package.json';
const save = state => {
    writeFileSync(`${record}.tmp`, JSON.stringify(state, null, 2));
    renameSync(`${record}.tmp`, record);
};
function clean() {
    const dirty = git('status', '--porcelain', '--', '.', ':(exclude)artifacts/**', ':(exclude)*codex-git-credential-*').split('\n').filter(Boolean);
    if (dirty.length) throw Error(`请先处理未提交的改动\n${dirty.join('\n')}`);
}
function prepare() {
    if (existsSync(record) && !json(record).completed) throw Error('已有未完成发行，请执行 release:desktop:resume');
    const current = read('VERSION').trim();
    const pkg = json(pkgFile);
    if (`v${pkg.version}` !== current || !semver.valid(current)) throw Error('桌面版本与项目版本不一致');
    const version = `v${semver.inc(current, 'patch')}`;
    const minSupportedVersion = pkg.minSupportedVersion ?? undefined;
    validateMinimum(version, minSupportedVersion);
    if (git('tag', '--list', version) || git('ls-remote', 'origin', `refs/heads/desktop-build/${version}`)) throw Error(`${version} 已存在`);
    const log = read('CHANGELOG.md');
    const notes = log.match(/^## Unreleased\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1].trim();
    const changelog = notes?.split('\n').flatMap(line => {
        const match = line.match(/^\+ \[(.+?)\]\s+(.+)$/);
        return match ? [{ type: match[1], content: match[2] }] : [];
    });
    if (!changelog?.length) throw Error('Unreleased 没有可发布内容');
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
    const files = ['VERSION', 'CHANGELOG.md', pkgFile];
    writeFileSync('VERSION', `${version}\n`);
    writeFileSync('CHANGELOG.md', log.replace('## Unreleased', `## Unreleased\n\n## ${version} - ${date}`));
    writeFileSync(pkgFile, JSON.stringify({ ...pkg, version: version.slice(1) }, null, 2) + '\n');
    console.log(git('status', '--short', '--', ...files), git('diff', '--', ...files));
    git('add', '--', ...files);
    git('diff', '--cached', '--check');
    git('commit', '-m', `chore(release): 发布桌面版 ${version}`, '--', ...files);
    const state = { version, minSupportedVersion, notes, changelog, commit: git('rev-parse', 'HEAD') };
    save(state);
    return state;
}
async function macBuild(state) {
    const branch = `desktop-build/${state.version}`;
    const endpoint = `${source}/actions/runs`;
    if (!state.run) {
        git('push', '--no-follow-tags', 'origin', `${state.commit}:refs/heads/${branch}`);
        await wait(10000);
        const runs = await api(`${endpoint}?head_sha=${state.commit}&branch=${encodeURIComponent(branch)}`);
        const run = runs.workflow_runs.find(r => r.path === '.github/workflows/desktop-mac.yml' && r.head_branch === branch);
        if (!run) throw Error('尚未发现对应的 Mac 构建，请稍后续发');
        state.run = run.id;
        save(state);
    }
    const url = `${endpoint}/${state.run}`;
    let run = await api(url);
    if (run.head_sha !== state.commit || run.head_branch !== branch) throw Error('Actions 提交不匹配');
    if (run.status === 'completed' && run.conclusion !== 'success') {
        await api(`${url}/rerun`, { method: 'POST' });
        throw Error('已重新发起 Mac 构建，完成后请续发');
    }
    console.log(run.html_url);
    while (run.status !== 'completed') {
        await wait(10000);
        run = await api(url);
    }
    if (run.conclusion !== 'success') throw Error(`Mac 构建失败 ${run.html_url}`);
    const { artifacts } = await api(`${url}/artifacts`);
    for (const platform of platforms.slice(1)) {
        const artifact = artifacts.find(a => a.name === platform && !a.expired);
        if (!artifact) throw Error(`${platform} 构建产物不可用`);
        const archive = join(output, `${platform}.zip`);
        await pipeline(await api(`${source}/actions/artifacts/${artifact.id}/zip`, { artifact: true }), createWriteStream(archive));
        await extract(archive, { dir: output });
    }
}
function manualMacRelease(state) {
    return state.version === 'v1.0.57' && state.macDmgOnly === true;
}
async function artifacts(state, uploadR2) {
    const tag = state.version;
    if (!/^v\d+\.\d+\.\d+$/.test(tag) || !/^[0-9a-f]{40}$/.test(state.commit)) throw Error('本地发行记录无效');
    if (!git('tag', '--list', tag)) git('tag', tag, state.commit);
    if (git('rev-parse', `${tag}^{commit}`) !== state.commit || git('rev-parse', 'HEAD') !== state.commit || read('VERSION').trim() !== tag) throw Error('请切回本地发行提交');
    const manual = manualMacRelease(state);
    const packages = [...packageFiles()].filter(item => !manual || !item.zip).map(({ platform, zip }) => ({ platform, zip, file: join(output, filename(tag, platform, zip)) }));
    const ready = async ({ platform, zip, file }) => {
        if (!existsSync(file) || !existsSync(`${file}.json`)) return false;
        const info = json(`${file}.json`);
        return info.channel === 'production' && info.platform === platform && info.commit === state.commit && info.version === tag && info.zip === zip &&
            (platform === 'win32-x64' || info.signed === !manual) && await matches(file, info);
    };
    if (!await ready(packages[0])) {
        execFileSync(resolveInstalledBinary(), ['build:cli'], { stdio: 'inherit' });
        execFileSync(process.execPath, ['apps/desktop/build.mjs', '--installer'], { stdio: 'inherit' });
    }
    for (const item of packages.slice(1)) {
        if (!await ready(item)) {
            await macBuild(state);
            break;
        }
    }
    for (const item of packages) if (!await ready(item)) throw Error(`${item.file} 签名、版本、提交或摘要不符`);
    const files = {};
    for (const { platform: p, zip, file } of packages) {
        const info = json(`${file}.json`);
        const { size, sha256, signed } = info;
        const mirrors = [];
        const cdn = uploadR2 && await uploadR2(tag, p, file, info);
        for (const site of Object.keys(sources)) {
            try { mirrors.push(await publishAsset(site, state, file, info)); }
            catch (e) {
                if (site !== 'Gitee') throw e;
                console.warn(`${p} Gitee 不可用，使用备用线路`, e.message);
            }
        }
        const asset = { size, sha256, signed, mirrors, cdn };
        if (zip) files[p].zip = asset;
        else files[p] = asset;
    }
    return files;
}
async function main() {
    if (command === 'verify') return verifyOnline();
    if (command === 'r2') return backfillR2(output);
    if (!['check', 'publish', 'resume', 'rollback'].includes(command) || process.platform !== 'win32' || process.arch !== 'x64') throw Error('请在 Windows x64 使用桌面发行命令');
    const uploadR2 = command === 'rollback' ? undefined : await connectR2();
    const sign = loadSigner();
    const resume = command === 'resume' ? json(record) : undefined;
    await preflight(command === 'rollback' || !!resume && manualMacRelease(resume));
    clean();
    if (command === 'check') return console.log('发布密钥与工作区检查通过');
    mkdirSync(output, { recursive: true });
    const latest = join(output, 'latest.json');
    if (command === 'rollback') {
        if (target !== `v${semver.valid(target)}` || !semver.valid(target)) throw Error('请指定要恢复的版本号');
        const doc = await (await fetch(`${sources.官方服务器}/versions/${target}.json`)).json();
        if (validate(doc).version !== target) throw Error('历史版本不匹配');
        await verifyAssets(doc);
        writeFileSync(latest, JSON.stringify(doc));
        await publishText('latest.json', latest);
        return verifyOnline(doc);
    }
    const state = resume ?? prepare();
    if (state.completed) return verifyOnline();
    if (!state.manifest) {
        const files = await artifacts(state, uploadR2);
        state.manifest = sign({ version: state.version, minSupportedVersion: state.minSupportedVersion,
            publishedAt: new Date().toISOString(), changelog: state.changelog, platforms: files });
        save(state);
    } else await verifyAssets(state.manifest);
    const doc = state.manifest;
    validate(doc);
    writeFileSync(latest, JSON.stringify(doc));
    const history = join(output, 'CHANGELOG.md');
    writeFileSync(history, git('show', `${state.commit}:CHANGELOG.md`).replace('## Unreleased\n\n', '') + '\n');
    await publishText(`versions/${doc.version}.json`, latest);
    await publishText('CHANGELOG.md', history);
    await publishText('latest.json', latest);
    await verifyOnline(doc);
    state.completed = true;
    save(state);
    console.log(`桌面版 ${doc.version} 发布完成`, doc.platforms);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
