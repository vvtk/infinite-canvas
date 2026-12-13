import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION, pluginIndexSchema, pluginIdFromName } from "../packages/shared/src/plugins.ts";
import { integrity, packPlugin, shouldPublish } from "../packages/workbench/scripts/pack-plugin.mjs";

const [action, selected, ...extra] = process.argv.slice(2);
if (!["sync", "publish", "check"].includes(action) || extra.length || (action === "sync" && selected)) throw new Error("用法：pnpm plugins:sync 或 pnpm plugins:publish [插件目录名]");
const source = "https://gitee.com/vvtk/llmroam_canvas_plugin.git";
const storage = "https://gitee.com/vvtk/llmroam_canvas_plugin_storage.git";
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" }).trim();
const head = git(".", "rev-parse", "HEAD");
const tree = git(".", "rev-parse", `${head}:plugins`);
const ids = git(".", "ls-tree", "-d", "--name-only", tree).split("\n").filter(id => id !== "template");
if (selected && !ids.includes(selected)) throw new Error(`非正式插件：${selected}`);
if (action !== "check" && git(".", "status", "--porcelain", "--", "plugins", "packages/plugin-sdk", "packages/shared", "packages/video-runtime", "VERSION")) throw new Error("请先提交插件及构建依赖改动");
if (git(".", "ls-tree", "-r", tree).split("\n").some(line => !line.startsWith("100") || /(?:\t|\/)(?:node_modules|dist|\.env[^/]*|\.npmrc)(?:\/|$)|\.(?:tgz|map|pem|key)$/i.test(line))) throw new Error("插件源码包含非普通文件、配置或构建产物");

function checkout(url, dir) {
    git(".", "clone", "--no-checkout", url, dir);
    const branches = git(dir, "branch", "-r", "--format=%(refname:short)");
    if (!branches) {
        git(dir, "symbolic-ref", "HEAD", "refs/heads/main");
        return false;
    }
    git(dir, "checkout", "-B", "main", "origin/main");
    return true;
}

function commit(dir, message, paths) {
    git(dir, "add", "--", ...paths);
    const status = git(dir, "status", "--short");
    console.log(status.split("\n").slice(0, 20).join("\n"), git(dir, "diff", "--cached", "--shortstat"));
    git(dir, "commit", "-m", message);
    git(dir, "push", "origin", "HEAD:refs/heads/main");
    const revision = git(dir, "rev-parse", "HEAD");
    if (!git(dir, "ls-remote", "origin", "refs/heads/main").startsWith(revision)) throw new Error("远程提交核对失败");
    console.log(`已推送并核对 main ${revision}`);
}

const temp = mkdtempSync(join(tmpdir(), "canvas-release-"));
const src = join(temp, "source"), dist = join(temp, "storage");
function snapshot() {
    const existing = action !== "check" && checkout(source, src);
    mkdirSync(src, { recursive: true });
    if (existing) git(src, "rm", "-r", "--", "plugins");
    const archive = join(temp, "plugins.tar");
    git(".", "archive", `--output=${archive}`, head, "plugins");
    execFileSync("tar", ["-xf", archive, "-C", src]);
    if (action === "check") return;
    git(src, "add", "--", "plugins");
    if (git(src, "rev-parse", `${git(src, "write-tree")}:plugins`) !== tree) throw new Error("插件快照与主仓提交不一致");
    if (!existing || git(src, "diff", "--cached", "--name-only")) commit(src, `chore(plugins): 同步插件源码 ${head.slice(0, 8)}`, ["plugins"]);
    else console.log("源码仓已同步");
}

async function publish() {
    const existing = action !== "check" && checkout(storage, dist);
    mkdirSync(dist, { recursive: true });
    const file = join(dist, "index.json");
    const index = existing ? pluginIndexSchema.parse(JSON.parse(readFileSync(file))) : { version: 1, plugins: [] };
    const major = Number(readFileSync("VERSION", "utf8").trim().replace(/^v/, "").split(".")[0]);
    const host = `>=${major}.0.0 <${major + 1}.0.0`;
    const revisions = [], paths = [];
    for (const id of selected ? [selected] : ids) {
        const dir = join(src, "plugins", id);
        const { name, version, pluginHost = host } = JSON.parse(readFileSync(join(dir, "package.json")));
        if (pluginIdFromName(name) !== id || name !== `canvas-plugin-${id}`) throw new Error(`插件名称不匹配：${id}`);
        let entry = index.plugins.find(item => item.name === name);
        if (!entry) index.plugins.push(entry = { name, versions: {} });
        const folder = `packages/${name}/${version}`;
        const tarball = `${folder}/${name}-${version}.tgz`;
        // 将源目录的 Git 树哈希放在发布提交中，不改变旧客户端严格校验的 index.json 格式。
        const revision = `${name}@${version} ${git(".", "rev-parse", `${tree}:${id}`)}`;
        const previous = entry.versions[version] && git(dist, "log", "-1", "--format=%B", "--", tarball);
        if (!shouldPublish({ name, version }, entry.versions, previous?.split("\n").includes(revision))) continue;
        const { bytes, pkg, icon } = await packPlugin(dir, id, { name, version });
        if (existsSync(join(dist, folder))) throw new Error(`${folder} 已存在`);
        mkdirSync(join(dist, folder), { recursive: true });
        writeFileSync(join(dist, tarball), bytes);
        entry.versions[version] = { tarball, integrity: integrity(bytes), host: pluginHost, pluginApi: PLUGIN_API_VERSION };
        Object.assign(entry, { title: pkg.infiniteCanvas.name, description: pkg.description, author: pkg.author, icon: icon && `${folder}/${pkg.infiniteCanvas.icon}` });
        if (icon) writeFileSync(join(dist, entry.icon), icon);
        paths.push(folder);
        revisions.push(revision);
    }
    if (!paths.length) return console.log("没有需要发布的新版本");
    index.plugins.sort((a, b) => a.name.localeCompare(b.name));
    writeFileSync(file, `${JSON.stringify(pluginIndexSchema.parse(index), null, 2)}\n`);
    if (action === "check") return;
    commit(dist, `chore(plugins): 发布 ${paths.length} 个插件版本\n\n${revisions.join("\n")}`, ["index.json", ...paths]);
    const remote = join(temp, "verify");
    git(".", "clone", "--depth=1", "--branch=main", storage, remote);
    const verified = pluginIndexSchema.parse(JSON.parse(readFileSync(join(remote, "index.json"))));
    if (!readFileSync(file).equals(readFileSync(join(remote, "index.json")))) throw new Error("远程目录不一致");
    for (const entry of verified.plugins) {
        for (const { tarball, integrity: expected } of Object.values(entry.versions)) {
            if (integrity(readFileSync(join(remote, tarball))) !== expected) throw new Error(`校验失败：${tarball}`);
        }
        if (entry.icon && !existsSync(join(remote, entry.icon))) throw new Error(`缺少图标：${entry.icon}`);
    }
    console.log(`远程目录及全部 ${verified.plugins.length} 个插件校验通过`);
}

try {
    snapshot();
    if (action !== "sync") await publish();
} finally {
    rmSync(temp, { recursive: true, force: true });
}
