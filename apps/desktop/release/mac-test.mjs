import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import semver from 'semver';
import { filename, matches, testSource } from '../update/manifest.mjs';

const platform = `darwin-${process.env.TARGET_ARCH}`;
if (!process.env.GITHUB_REF?.startsWith('refs/heads/desktop-test/mac-') || process.platform !== 'darwin' || !process.env.GITHUB_ACTIONS) {
    throw Error('仅允许在独立 Mac 测试工作流中运行');
}
// 每个架构和构建批次使用独立测试密钥；私钥只在本进程内存中存在。
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const pkgPath = 'apps/desktop/package.json';
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
const dist = 'apps/desktop/dist';
const env = { ...process.env };
for (const name of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) delete env[name];
const first = semver.inc(pkg.version, 'patch');
const second = semver.inc(first, 'patch');
for (const version of [first, second]) {
    writeFileSync('VERSION', `v${version}\n`);
    writeFileSync(pkgPath, JSON.stringify({ ...pkg, version }));
    execFileSync('pnpm', ['build:cli'], { stdio: 'inherit', env });
    execFileSync(process.execPath, ['apps/desktop/build.mjs', '--installer'], {
        stdio: 'inherit', env: { ...process.env, MAC_TEST_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }) },
    });
}
const version = `v${second}`;
async function asset(zip) {
    const name = filename(version, platform, zip);
    const path = join(dist, name);
    const info = JSON.parse(readFileSync(`${path}.json`, 'utf8'));
    if (!info.signed || info.channel !== 'test' || info.platform !== platform || info.version !== version || info.zip !== zip ||
        info.commit !== process.env.GITHUB_SHA || !await matches(path, info)) throw Error(`测试产物不符：${name}`);
    return { size: info.size, sha256: info.sha256, signed: true, mirrors: [`${testSource}/${name}`] };
}
const data = {
    version, publishedAt: new Date().toISOString(), changelog: [{ type: '测试', content: '仅用于本机验证 Mac 签名与升级，不是正式发行版。' }],
    platforms: { [platform]: { ...await asset(false), zip: await asset(true) } },
};
const signature = sign(null, Buffer.from(JSON.stringify(data)), privateKey).toString('base64');
writeFileSync(join(dist, 'mac-test-latest.json'), JSON.stringify({ ...data, signature }));
