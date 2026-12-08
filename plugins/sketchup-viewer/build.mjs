import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPlugin } from "@infinite-canvas/plugin-sdk/build";

const root = fileURLToPath(new URL("./", import.meta.url));
const parserWorker = {
    name: "sketchup-parser-worker",
    setup(builder) {
        builder.onResolve({ filter: /^sketchup:worker$/ }, () => ({ path: "parser", namespace: "sketchup" }));
        builder.onLoad({ filter: /^parser$/, namespace: "sketchup" }, async () => {
            const result = await build({
                absWorkingDir: root, entryPoints: ["src/viewer/parse-worker.ts"],
                bundle: true, write: false, metafile: true, minify: true, format: "iife", target: "es2022",
                loader: { ".jpg": "base64" },
            });
            return {
                contents: result.outputFiles[0].text, loader: "text",
                watchFiles: Object.keys(result.metafile.inputs).map(path => resolve(root, path)),
            };
        });
    },
};

const fiberHostReact = {
    name: "sketchup-fiber-host-react",
    setup(builder) {
        builder.onLoad({ filter: /events-[^/\\]+\.esm\.js$/ }, async ({ path }) => {
            if (!/[\\/]@react-three[\\/]fiber[\\/]dist[\\/]/.test(path)) return;
            const source = await readFile(path, "utf8");
            // Match the host's React mode even when an uploaded production archive runs in Vite dev.
            const mode = '(typeof globalThis.InfiniteCanvasRuntime.React.captureOwnerStack === "function" ? "development" : "production")';
            return { contents: source.replaceAll("process.env.NODE_ENV", mode), loader: "js", resolveDir: dirname(path) };
        });
    },
};

await buildPlugin(import.meta.url, {
    publicDir: process.argv.includes("--package") ? undefined : new URL("../../packages/workbench/public/plugins/", import.meta.url),
    clientPlugins: [parserWorker, fiberHostReact],
});
