import { buildPlugin } from "@infinite-canvas/plugin-sdk/build";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// 插件随包携带单线程 WASM 与 worker，路径始终相对插件模块。
// 必须按 import 条件解析 ESM；require 条件会选到无法在模块 worker 中加载的 UMD。
const core = fileURLToPath(import.meta.resolve("@ffmpeg/core"));
const assets = {
    worker: join(dirname(fileURLToPath(import.meta.resolve("@ffmpeg/ffmpeg"))), "worker.js"),
    core,
    wasm: join(dirname(core), "ffmpeg-core.wasm"),
};
await buildPlugin(import.meta.url, {
    clientPlugins: [{
        name: "video-edit-assets",
        setup(builder) {
            builder.onResolve({ filter: /^@ffmpeg\/ffmpeg\/worker\?worker&url$/ }, () => ({ path: "worker", namespace: "video-edit-url" }));
            builder.onResolve({ filter: /^@ffmpeg\/core\?url$/ }, () => ({ path: "core", namespace: "video-edit-url" }));
            builder.onResolve({ filter: /^@ffmpeg\/core\/wasm\?url$/ }, () => ({ path: "wasm", namespace: "video-edit-url" }));
            builder.onResolve({ filter: /^video-edit:/ }, ({ path }) => ({ path: path.slice(11), namespace: "video-edit-url" }));
            builder.onLoad({ filter: /.*/, namespace: "video-edit-url" }, ({ path }) => ({
                contents: `import path from ${JSON.stringify("video-edit-file:" + path)}; export default new URL(path, import.meta.url).href;`,
            }));
            builder.onResolve({ filter: /^video-edit-file:/ }, ({ path }) => ({ path: assets[path.slice(16)], namespace: "video-edit-file" }));
            builder.onLoad({ filter: /.*/, namespace: "video-edit-file" }, async ({ path }) => {
                if (path !== assets.worker) return { contents: await readFile(path), loader: "file", watchFiles: [path] };
                // worker.js imports constants/errors beside itself; bundle them before the file loader moves it.
                const result = await build({ entryPoints: [path], bundle: true, write: false, format: "esm", platform: "browser", metafile: true });
                return { contents: result.outputFiles[0].contents, loader: "file", watchFiles: Object.keys(result.metafile.inputs) };
            });
        },
    }],
    esbuild: { loader: { ".wasm": "file" } },
});
