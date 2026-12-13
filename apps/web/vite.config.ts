import { defineConfig, loadEnv, mergeConfig } from "vite";
import { workbenchViteConfig } from "../../packages/workbench/vite";

export default defineConfig(({ command, mode, isPreview }) => {
    const config = workbenchViteConfig(new URL("./", import.meta.url));
    if (command !== "serve") return config;
    const env = loadEnv(mode, config.root!, ["CANVAS_CLOUD_DEV_API", "VITE_CANVAS_CLOUD_ENABLED"]);
    const target = env.CANVAS_CLOUD_DEV_API || (!isPreview && env.VITE_CANVAS_CLOUD_ENABLED !== "0" && "http://127.0.0.1:3001");
    return target ? mergeConfig(config, { server: { proxy: { "/api": target } } }) : config;
});
