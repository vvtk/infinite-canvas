import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const source = "https://gitee.com/vvtk/llmroam_canvas_plugin.git";
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" }).trim();
const head = git(".", "rev-parse", "HEAD");
const tree = git(".", "rev-parse", `${head}:plugins`);
if (process.argv.length > 2) throw new Error("用法：pnpm plugins:sync");
if (git(".", "status", "--porcelain", "--", "plugins")) throw new Error("请先提交插件改动");
if (git(".", "ls-tree", "-r", tree).split("\n").some(line => !line.startsWith("100") || /(?:\t|\/)(?:node_modules|dist|\.env[^/]*|\.npmrc)(?:\/|$)|\.(?:tgz|map|pem|key)$/i.test(line))) throw new Error("插件源码包含非普通文件、配置或构建产物");

const temp = mkdtempSync(join(tmpdir(), "canvas-plugin-source-"));
const src = join(temp, "source");
try {
    git(".", "clone", "--single-branch", "--branch", "main", source, src);
    git(src, "rm", "-r", "--", "plugins");
    const archive = join(temp, "plugins.tar");
    git(".", "archive", `--output=${archive}`, head, "plugins");
    execFileSync("tar", ["-xf", archive, "-C", src]);
    git(src, "add", "--", "plugins");
    if (git(src, "rev-parse", `${git(src, "write-tree")}:plugins`) !== tree) throw new Error("插件快照与主仓提交不一致");
    if (git(src, "diff", "--cached", "--name-only")) {
        console.log(git(src, "status", "--short"), git(src, "diff", "--cached", "--shortstat"));
        git(src, "commit", "-m", `chore(plugins): 同步插件源码 ${head.slice(0, 8)}`);
        git(src, "push", "origin", "HEAD:refs/heads/main");
        const revision = git(src, "rev-parse", "HEAD");
        if (!git(src, "ls-remote", "origin", "refs/heads/main").startsWith(revision)) throw new Error("远程提交核对失败");
        console.log(`已推送并核对 main ${revision}`);
    } else console.log("源码仓已同步");
} finally {
    rmSync(temp, { recursive: true, force: true });
}
