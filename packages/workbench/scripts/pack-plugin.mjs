import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { packTar, unpackTar } from "modern-tar";
import { gt, valid } from "semver";
import { PLUGIN_PACKAGE_MAX_BYTES, pluginArchiveFiles, readPluginArchive, readPluginClientFiles } from "@infinite-canvas/shared/plugins";

export const integrity = bytes => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

export function shouldPublish({ name, version }, versions, unchanged) {
    if (!valid(version)) throw new Error(`${name} 版本无效`);
    if (versions[version] && unchanged) return false;
    if (Object.keys(versions).some(previous => !gt(version, previous))) throw new Error(`${name}@${version} 已发布或版本过低，请先提升版本号`);
    return true;
}

// 市场包只包含运行文件。开发包的 exports、src/api、脚本和依赖清单不参与打包。
export async function packPlugin(dir, id, { name, version }) {
    const read = file => readFileSync(join(dir, file));
    const json = file => JSON.parse(read(file));
    const dependencies = resolve("plugins", id, "node_modules");
    if (id === "cadcraft" && !existsSync(join(dependencies, ".cache/cadcraft-engine/cadcraft-web_bg.wasm"))) {
        execFileSync("docker", ["build", "--target", "cadcraft-engine", "--output", "type=local,dest=plugins/cadcraft/node_modules/.cache/cadcraft-engine", "."], { stdio: "inherit" });
    }
    symlinkSync(dependencies, join(dir, "node_modules"), "junction");
    execFileSync(process.execPath, ["build.mjs", "--package"], { cwd: dir, stdio: "inherit" });
    const manifest = "dist/client.js.files.json";
    const files = new Map([["package.json", Buffer.from(JSON.stringify({ name, version, type: "module" }))]]);
    for (const file of ["plugin.json", manifest, "GUIDE.md", "LICENSE", "THIRD_PARTY_NOTICES.md", "icon.svg", "icon.png", "icon.webp"]) {
        if (existsSync(join(dir, file))) files.set(file, read(file));
    }
    files.set("dist/client.js", read("dist/client.js"));
    const pkg = readPluginArchive(files);
    const index = readPluginClientFiles(pkg, version, json(manifest));
    for (const file of index.files) {
        if (!/^dist\/(?:[\w-]+\/)*[\w.-]+\.(?:m?js|css|wasm|whl|otf|ttf|woff2?|png|webp|jpe?g|svg|gif|avif|mp[34]|wav|webm)$/.test(file) &&
            !/^dist\/cadcraft-licenses\/(?:LICENSE-APACHE|LICENSE-MIT|ATTRIBUTION\.md|NOTICE|OFL-NotoSansSC\.txt)$/.test(file)) throw new Error(`禁止发布文件 ${file}`);
        const body = read(file);
        if (/\.(?:m?js|css)$/.test(file) && body.includes("sourceMappingURL=")) throw new Error(`禁止发布源码映射 ${file}`);
        files.set(file, body);
    }
    const entries = Array.from(files, ([file, body]) => ({ header: { name: `package/${file}`, size: body.length, type: "file", mtime: new Date(0) }, body }));
    const bytes = gzipSync(await packTar(entries));
    if (bytes.length > PLUGIN_PACKAGE_MAX_BYTES) throw new Error(`${name} 超出安装包上限`);
    const unpacked = pluginArchiveFiles(await unpackTar(gunzipSync(bytes)));
    const actual = readPluginArchive(unpacked);
    if (actual.name !== name || actual.version !== version || actual.infiniteCanvas.id !== id || unpacked.size !== files.size ||
        [...files].some(([file, data]) => !unpacked.has(file) || !data.equals(unpacked.get(file)))) throw new Error(`${name} 解包验证失败`);
    console.log(`${name}@${version} 解包验证通过，${files.size} 个文件，${bytes.length} 字节`);
    return { bytes, pkg: actual, icon: files.get(actual.infiniteCanvas.icon) };
}
