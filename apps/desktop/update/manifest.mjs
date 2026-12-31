import { createHash, verify } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import semver from 'semver';

export const repo = 'vvtk/llmroam_canvas_release';
export const official = 'https://canvas.llmroam.com/desktop-updates';
// 仅隔离构建在签名前写入测试配置和一次性验签公钥，不接受客户端环境变量覆盖。
export const testPlatform = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).macTestPlatform;
export const testSource = 'http://127.0.0.1:18457';
export const sources = testPlatform ? { 本机测试: testSource } : {
    Gitee: `https://gitee.com/${repo}/raw/master`,
    GitHub: `https://raw.githubusercontent.com/${repo}/main`,
    官方服务器: official,
};
export const platforms = testPlatform ? [testPlatform] : ['win32-x64', 'darwin-arm64', 'darwin-x64'];
export const filename = (version, platform, zip = false) => `InfiniteCanvas-${version}-${platform}.${platform === 'win32-x64' ? 'exe' : zip ? 'zip' : 'dmg'}`;
export const cdnOrigin = 'https://cnd.llmroam.com';
// v1.0.41 严格校验 mirrors 数组。CDN 使用独立签名字段，旧版仍可按原线路升级。
export function downloadUrls(file) {
    return file.cdn ? [file.cdn, ...file.mirrors] : file.mirrors;
}
export function mirrors(version, platform, zip = false) {
    const path = `${version}/${filename(version, platform, zip)}`;
    if (testPlatform) return { 本机测试: `${testSource}/${filename(version, platform, zip)}` };
    return {
        Gitee: `https://gitee.com/${repo}/releases/download/${path}`,
        GitHub: `https://github.com/${repo}/releases/download/${path}`,
        官方服务器: `${official}/${path}`,
    };
}
// 不传清单时枚举新发行所需的全部产物；历史清单可能只有 DMG。
export function* packageFiles(files) {
    for (const platform of platforms) {
        const file = files?.[platform];
        yield { platform, zip: false, file };
        if (files ? file?.zip !== undefined : platform.startsWith('darwin-')) {
            yield { platform, zip: true, file: file?.zip };
        }
    }
}
const publicKey = readFileSync(new URL('./public.pem', import.meta.url));
export function validateMinimum(version, minimum) {
    if (minimum === undefined) return;
    if (!semver.valid(minimum) || minimum !== `v${semver.valid(minimum)}` || semver.prerelease(minimum) || semver.gt(minimum, version)) {
        throw Error('最低支持版本必须是带 v 前缀且不高于发布版本的正式版本');
    }
}
export function validate({ signature, ...data }) {
    if (!verify(null, Buffer.from(JSON.stringify(data)), publicKey, Buffer.from(signature, 'base64'))) throw Error('更新清单签名无效');
    const { version, publishedAt, changelog } = data;
    if (!semver.valid(version) || version !== `v${semver.valid(version)}` || semver.prerelease(version) || !Number.isFinite(Date.parse(publishedAt)) ||
        !Array.isArray(changelog) || !changelog.every(item => typeof item.type === 'string' && typeof item.content === 'string')) throw Error('版本信息无效');
    validateMinimum(version, data.minSupportedVersion);
    if (Object.keys(data.platforms).length !== platforms.length) throw Error('安装包平台无效');
    for (const { platform, zip, file } of packageFiles(data.platforms)) {
        if (zip && (!platform.startsWith('darwin-') || !data.platforms[platform].signed || file?.signed !== true)) throw Error('Mac 更新包必须签名');
        const expected = mirrors(version, platform, zip);
        if (file?.cdn !== undefined && (testPlatform || file.cdn !== `${cdnOrigin}/${version}/${filename(version, platform, zip)}`)) throw Error('CDN 安装包地址无效');
        if (!file || !Number.isSafeInteger(file.size) || file.size <= 0 || !/^[a-f0-9]{64}$/.test(file.sha256) || typeof file.signed !== 'boolean' ||
            !Array.isArray(file.mirrors) || !file.mirrors.length || ![Object.values(expected), Object.values(expected).slice(1)].some(list => JSON.stringify(file.mirrors) === JSON.stringify(list))) throw Error(`${platform} 安装包信息无效`);
    }
    return data;
}
export async function digest(stream) {
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of stream) {
        hash.update(chunk);
        size += chunk.length;
    }
    return { size, sha256: hash.digest('hex') };
}
export async function matches(path, file) {
    const actual = await digest(createReadStream(path));
    return actual.size === file.size && actual.sha256 === file.sha256;
}
