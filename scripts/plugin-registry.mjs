import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";

const repository = "https://gitee.com/vvtk/llmroam_canvas_plugin_storage.git";
const types = { svg: "image/svg+xml", webp: "image/webp", png: "image/png", tgz: "application/octet-stream" };
const run = promisify(execFile);

// 只对外提供已校验的 Git 快照。切换引用前的请求继续按原提交读取，不暴露仓库目录。
export function pluginRegistry(cache, remote = repository) {
    const options = { cwd: cache, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } };
    const git = async (...args) => (await run("git", args, options)).stdout.trim();
    const blob = (rev, file) => {
        const child = spawn("git", ["cat-file", "blob", `${rev}:${file}`], { ...options, stdio: ["ignore", "pipe", "inherit"] });
        child.on("error", error => child.stdout.destroy(error));
        return child.stdout;
    };
    let active, pending;
    async function load(rev) {
        const json = await git("show", `${rev}:index.json`);
        const index = JSON.parse(json);
        if (index.version !== 1 || !Array.isArray(index.plugins) || !index.plugins.length) throw new Error("无效的插件目录");
        const allowed = new Set();
        for (const entry of index.plugins) {
            const { name, title, versions, icon } = entry;
            if (!/^canvas-plugin-[a-z0-9-]+$/.test(name) || !title || !Object.keys(versions).length) throw new Error("无效的插件信息");
            for (const [version, item] of Object.entries(versions)) {
                const folder = `packages/${name}/${version}`;
                if (!/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version) || !item.host || !Number.isInteger(item.pluginApi) || item.tarball !== `${folder}/${name}-${version}.tgz`) throw new Error(`无效的版本 ${name}@${version}`);
                const hash = createHash("sha512");
                for await (const chunk of blob(rev, item.tarball)) hash.update(chunk);
                if (`sha512-${hash.digest("base64")}` !== item.integrity) throw new Error(`校验失败 ${item.tarball}`);
                allowed.add(item.tarball);
                if (icon && ["svg", "png", "webp"].some(ext => icon === `${folder}/icon.${ext}`)) {
                    await git("cat-file", "-e", `${rev}:${icon}`);
                    allowed.add(icon);
                }
            }
            if (icon && !allowed.has(icon)) throw new Error(`无效的图标 ${name}`);
        }
        return { rev, json, allowed };
    }
    async function refresh() {
        if (!active) {
            await mkdir(cache, { recursive: true });
            await git("init", "--bare", "--quiet");
            const last = await git("rev-parse", "--verify", "refs/heads/verified").catch(() => null);
            if (last) active = await load(last);
        }
        await git("fetch", "--depth=1", "--quiet", "--no-tags", remote, "refs/heads/main");
        const rev = await git("rev-parse", "--verify", "FETCH_HEAD");
        if (active?.rev === rev) return;
        const next = await load(rev);
        await git("update-ref", "refs/heads/verified", rev);
        active = next;
    }
    return async (req, res) => {
        if (!["GET", "HEAD"].includes(req.method)) return res.writeHead(405).end();
        const file = req.url.split("?")[0].slice(1);
        const index = file === "index.json";
        if (!index && !/^packages\/canvas-plugin-[a-z0-9-]+\/[\w.+-]+\/[\w.+-]+\.(?:tgz|svg|png|webp)$/.test(file)) return res.writeHead(404).end();
        if (index || !active) {
            pending ??= refresh().finally(() => { pending = undefined; });
            try { await pending; }
            catch (error) {
                console.error("插件目录同步失败", error.message);
                if (!active) return res.writeHead(503).end();
                res.setHeader("X-Plugin-Registry-Stale", "1");
            }
        }
        if (!index && !active.allowed.has(file)) return res.writeHead(404).end();
        res.setHeader("Content-Type", index ? "application/json; charset=utf-8" : types[file.split(".").pop()]);
        res.setHeader("Cache-Control", index ? "no-store" : "public, immutable");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
        if (req.method === "HEAD") return res.end();
        if (index) return res.end(active.json);
        await pipeline(blob(active.rev, file), res).catch(() => res.destroy());
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    createServer(pluginRegistry(process.argv[2] || "/cache")).listen(8080);
}
