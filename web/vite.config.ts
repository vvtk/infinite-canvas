import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

import { parseChangelog } from "./src/lib/release";

const webDir = dirname(fileURLToPath(import.meta.url));
const localVersion = readFileSync(resolve(webDir, "../VERSION"), "utf8").trim() || "dev";
const localChangelog = readFileSync(resolve(webDir, "../CHANGELOG.md"), "utf8");

// Expose /plugins/index.json with local plugin files from public/plugins.
// The frontend can discover and list them when enabled; development reads the directory live, while builds emit a static registry.
function localPluginsManifest(): Plugin {
    const pluginsDir = resolve(webDir, "public/plugins");
    const listLocalPlugins = () => {
        try {
            return readdirSync(pluginsDir)
                .filter((file) => file.endsWith(".js"))
                .sort()
                .map((file) => `/plugins/${file}`);
        } catch {
            return [];
        }
    };
    return {
        name: "local-plugins-manifest",
        configureServer(server) {
            server.middlewares.use("/plugins/index.json", (_req, res) => {
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify(listLocalPlugins()));
            });
        },
        generateBundle() {
            this.emitFile({ type: "asset", fileName: "plugins/index.json", source: JSON.stringify(listLocalPlugins()) });
        },
    };
}

// Serve the locally built official registry to the dev app on the same origin.
function officialPluginsDevRegistry(): Plugin {
    const dist = resolve(webDir, "../plugins/canvas/registry/dist");
    return {
        name: "official-plugins-dev-registry",
        configureServer(server) {
            server.middlewares.use("/__official-plugins", (req, res) => {
                const file = req.url?.split("?", 1)[0]?.slice(1) || "";
                if (file === "official-plugins.json" || /^[a-z0-9-]+\.js$/.test(file)) {
                    try {
                        const content = readFileSync(resolve(dist, file));
                        res.setHeader("Content-Type", file.endsWith(".json") ? "application/json" : "text/javascript");
                        res.end(content);
                        return;
                    } catch {
                        // The registry build is optional in development.
                    }
                }
                res.statusCode = 404;
                res.end();
            });
        },
    };
}

export default defineConfig({
    server: { proxy: { "/api": { target: process.env.CANVAS_API_URL || "http://127.0.0.1:3001", changeOrigin: false } } },
    base: process.env.VITE_BASE || "/",
    plugins: [react(), localPluginsManifest(), officialPluginsDevRegistry()],
    resolve: {
        alias: {
            "@": resolve(webDir, "src"),
        },
    },
    define: {
        __APP_VERSION__: JSON.stringify(localVersion),
        __APP_RELEASES__: JSON.stringify(parseChangelog(localChangelog)),
    },
});
