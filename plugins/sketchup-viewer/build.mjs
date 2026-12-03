import { build } from "esbuild";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPlugin } from "@infinite-canvas/plugin-sdk/build";

const root = fileURLToPath(new URL("./", import.meta.url));
const options = {
    absWorkingDir: root, bundle: true, write: false, metafile: true, minify: true, format: "iife",
    target: "es2022", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
};

const viewerDocument = {
    name: "sketchup-viewer-document",
    setup(builder) {
        builder.onResolve({ filter: /^sketchup:document$/ }, () => ({ path: "document", namespace: "sketchup" }));
        builder.onLoad({ filter: /^document$/, namespace: "sketchup" }, async () => {
            const worker = await build({ ...options, entryPoints: ["src/viewer/parse-worker.ts"] });
            const viewer = await build({
                ...options, entryPoints: ["src/viewer/main.tsx"], outfile: "viewer.js",
                define: { ...options.define, __SKP_WORKER__: JSON.stringify(worker.outputFiles[0].text) },
            });
            const js = viewer.outputFiles.find(file => file.path.endsWith(".js")).text;
            const css = viewer.outputFiles.find(file => file.path.endsWith(".css")).text;
            const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src blob: data:; connect-src blob: data:; worker-src blob:"><style>${css}</style><body><div id="root"></div><script>${js.replace(/<(\/script|script|!--)/gi, "\\x3C$1")}</script></body></html>`;
            const inputs = [...Object.keys(viewer.metafile.inputs), ...Object.keys(worker.metafile.inputs)];
            return { contents: html, loader: "text", watchFiles: inputs.map(path => resolve(root, path)) };
        });
    },
};

await buildPlugin(import.meta.url, {
    publicDir: process.argv.includes("--package") ? undefined : new URL("../../packages/workbench/public/plugins/", import.meta.url),
    clientPlugins: [viewerDocument],
});
