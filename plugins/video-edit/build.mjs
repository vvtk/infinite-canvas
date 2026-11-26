import { buildPlugin } from "@infinite-canvas/plugin-sdk/build";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
// 插件随包携带单线程 WASM 与 worker，路径始终相对插件模块。
const assets = {
    worker: join(dirname(require.resolve("@ffmpeg/ffmpeg")), "worker.js"),
    core: require.resolve("@ffmpeg/core"),
    wasm: require.resolve("@ffmpeg/core/wasm"),
};
await buildPlugin(import.meta.url, {
    clientPlugins: [{
        name: "video-edit-assets",
        setup(builder) {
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
});
