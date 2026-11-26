import { defineConfig, mergeConfig } from "vite";
import { workbenchViteConfig } from "../../packages/workbench/vite";

export default defineConfig(() => {
    const config = workbenchViteConfig(new URL("./", import.meta.url));
    const target = process.env.CANVAS_CLOUD_DEV_API;
    return target ? mergeConfig(config, { server: { proxy: { "/api": target } } }) : config;
});
