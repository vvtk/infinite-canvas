import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { buildPlugin } from "@infinite-canvas/plugin-sdk/build";

const cache = fileURLToPath(new URL("./node_modules/.cache/", import.meta.url));
const engine = join(cache, "cadcraft-engine");
const dist = fileURLToPath(new URL("./dist/cadcraft-licenses/", import.meta.url));
const glue = join(engine, "cadcraft-web.js");
const fontName = "NotoSansCJKsc-Regular.otf";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
await mkdir(cache, { recursive: true });
await mkdir(dist, { recursive: true });
for (const file of ["LICENSE-APACHE", "LICENSE-MIT", "ATTRIBUTION.md", "NOTICE"]) {
    await copyFile(join(engine, file), join(dist, file)).catch(error => {
        if (error.code !== "ENOENT") throw error;
        throw new Error("缺少 CAD Web 引擎，请按 plugins/cadcraft/GUIDE.md 构建。", { cause: error });
    });
}

const fonts = "https://raw.githubusercontent.com/notofonts/noto-cjk/523d033d6cb47f4a80c58a35753646f5c3608a78/";
// Use a static Regular font so the renderer does not pick the variable font's Thin default.
for (const [name, url, target, hash] of [
    [fontName, `Sans/OTF/SimplifiedChinese/${fontName}`, cache, "2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b"],
    ["OFL-NotoSansSC.txt", "LICENSE", dist, "6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2"],
]) {
    const path = join(target, name);
    const cached = await readFile(path).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (cached && digest(cached) === hash) continue;
    const response = await fetch(fonts + url);
    if (!response.ok) throw new Error(`下载 CAD 字体资源失败 (${response.status})`);
    const downloaded = Buffer.from(await response.arrayBuffer());
    if (digest(downloaded) !== hash) throw new Error(`CAD 字体资源校验失败：${name}`);
    await writeFile(path, downloaded);
}
const wheelName = "ezdxf-1.4.5-py3-none-any.whl";
const wheelPath = join(cache, wheelName);
const wheelSha = "70a79ec7d40990f60453e3c87ffe9f668907ee061cf6f4c0a3794d032ec2b40e";
const wheel = await readFile(wheelPath).catch(error => { if (error.code !== "ENOENT") throw error; });
if (!wheel || digest(wheel) !== wheelSha) {
    const response = await fetch(`https://files.pythonhosted.org/packages/fb/d7/9f420747a1edf562cabff228f8d1f7a16530ad021ea6f84c775ca15dec9b/${wheelName}`);
    if (!response.ok) throw new Error(`下载 ezdxf 失败 (${response.status})`);
    const downloaded = Buffer.from(await response.arrayBuffer());
    if (digest(downloaded) !== wheelSha) throw new Error("ezdxf 发行包校验失败");
    await writeFile(wheelPath, downloaded);
}

const embed = {
    name: "cadcraft-web",
    setup(builder) {
        builder.onResolve({ filter: /^cadcraft:ezdxf-wheel$/ }, () => ({ path: "ezdxf-wheel", namespace: "cadcraft" }));
        builder.onLoad({ filter: /^ezdxf-wheel$/, namespace: "cadcraft" }, () => ({
            resolveDir: cache,
            contents: `import path from ${JSON.stringify(`./${wheelName}`)}; export default new URL(path, import.meta.url).href;`,
        }));
        builder.onResolve({ filter: /^cadcraft:ezdxf-worker$/ }, () => ({ path: "ezdxf-worker", namespace: "cadcraft" }));
        builder.onLoad({ filter: /^ezdxf-worker$/, namespace: "cadcraft" }, async () => {
            const path = fileURLToPath(new URL("./src/agent/ezdxf-worker.js", import.meta.url));
            return { contents: await readFile(path, "utf8"), loader: "text", watchFiles: [path] };
        });
        builder.onResolve({ filter: /^cadcraft:(document|wasm|cjk-font)$/ }, ({ path }) => ({ path, namespace: "cadcraft" }));
        builder.onLoad({ filter: /:wasm$/, namespace: "cadcraft" }, () => ({
            resolveDir: engine,
            contents: `import path from ${JSON.stringify("./cadcraft-web_bg.wasm")}; export default new URL(path, import.meta.url).href;`,
        }));
        builder.onLoad({ filter: /:cjk-font$/, namespace: "cadcraft" }, () => ({
            resolveDir: cache,
            contents: `export { default } from ${JSON.stringify(`./${fontName}`)};`,
        }));
        builder.onLoad({ filter: /:document$/, namespace: "cadcraft" }, async () => {
            const entry = fileURLToPath(new URL("./src/editor/frame.ts", import.meta.url));
            const result = await build({
                entryPoints: [entry], bundle: true, write: false, format: "esm", target: "es2022", minify: true, metafile: true,
                plugins: [{ name: "cadcraft-wasm-bindings", setup: frame => {
                    frame.onResolve({ filter: /^cadcraft:bindings$/ }, () => ({ path: glue }));
                } }],
            });
            const script = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
            return {
                watchFiles: [entry, ...["protocol", "view"].map(name => fileURLToPath(new URL(`./src/editor/${name}.ts`, import.meta.url)))],
                loader: "text",
                contents: `<!doctype html><meta charset="utf-8"><style>html,body,canvas{margin:0;width:100%;height:100%;overflow:hidden}canvas{display:block}</style><canvas id="cadcraft_canvas" data-host="page" aria-label="CAD"></canvas><script type="module">${script}</script>`,
            };
        });
    },
};
await buildPlugin(import.meta.url, {
    clientPlugins: [embed],
    publicDir: process.argv.includes("--package") ? undefined : new URL("../../packages/workbench/public/plugins/", import.meta.url),
    esbuild: { loader: { ".wasm": "file", ".whl": "file", ".otf": "file" } },
});
