import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { unzipSync } from "fflate";
import { buildPlugin } from "@infinite-canvas/plugin-sdk/build";

const version = "0.21.0";
const sha256 = "196dcb94489b088079790378ee331765d7abf4738da262563ceb08019b408ee3";
const release = `cadcraft-web-${version}`;
const cache = fileURLToPath(new URL("./node_modules/.cache/", import.meta.url));
const archive = join(cache, `${release}.zip`);
await mkdir(cache, { recursive: true });
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
let bytes = await readFile(archive).catch(error => { if (error.code !== "ENOENT") throw error; });
if (!bytes || digest(bytes) !== sha256) {
    const response = await fetch(`https://github.com/storytold/cadcraft/releases/download/v${version}/${release}.zip`);
    if (!response.ok) throw new Error(`下载 CADCraft Web 失败 (${response.status})`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (digest(bytes) !== sha256) throw new Error("CADCraft Web 发行包校验失败");
    const temp = await mkdtemp(join(cache, "download-"));
    const downloaded = join(temp, `${release}.zip`);
    await writeFile(downloaded, bytes);
    await rename(downloaded, archive);
}
const bindingName = "cadcraft-web-ec8c5d445912783";
const engineFiles = [`${bindingName}.js`, `${bindingName}_bg.wasm`, "snippets/eframe-d31a8450ea12dfc1/inline0.js"];
const licenseFiles = ["LICENSE-APACHE", "LICENSE-MIT", "ATTRIBUTION.md", "NOTICE"];
const entries = new Set([...engineFiles, ...licenseFiles].map(file => `${release}/${file}`));
const files = unzipSync(bytes, { filter: ({ name }) => entries.has(name) });
const upstream = join(cache, release);
const dist = fileURLToPath(new URL("./dist/cadcraft-licenses/", import.meta.url));
await mkdir(join(upstream, "snippets/eframe-d31a8450ea12dfc1"), { recursive: true });
await mkdir(dist, { recursive: true });
for (const file of [...engineFiles, ...licenseFiles]) {
    const data = files[`${release}/${file}`];
    if (!data) throw new Error(`CADCraft Web 发行包缺少 ${file}`);
    await writeFile(join(engineFiles.includes(file) ? upstream : dist, file), data);
}
const glue = join(upstream, engineFiles[0]);
const wasm = join(upstream, engineFiles[1]);

const embed = {
    name: "cadcraft-web",
    setup(builder) {
        builder.onResolve({ filter: /^cadcraft:(document|wasm)$/ }, ({ path }) => ({ path, namespace: "cadcraft" }));
        builder.onLoad({ filter: /:wasm$/, namespace: "cadcraft" }, async () => ({
            contents: `import path from ${JSON.stringify(wasm.replaceAll("\\", "/"))}; export default new URL(path, import.meta.url).href;`,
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
                watchFiles: [entry, fileURLToPath(new URL("./src/editor/protocol.ts", import.meta.url))],
                loader: "text",
                contents: `<!doctype html><meta charset="utf-8"><style>html,body,canvas{margin:0;width:100%;height:100%;overflow:hidden}canvas{display:block}</style><canvas id="cadcraft_canvas" data-host="page" aria-label="CADCraft"></canvas><script type="module">${script}</script>`,
            };
        });
    },
};
await buildPlugin(import.meta.url, {
    clientPlugins: [embed],
    publicDir: process.argv.includes("--package") ? undefined : new URL("../../packages/workbench/public/plugins/", import.meta.url),
    esbuild: { loader: { ".wasm": "file" } },
});
