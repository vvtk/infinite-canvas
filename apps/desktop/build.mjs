import { packager } from "@electron/packager";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = JSON.parse(await readFile(new URL("package.json", import.meta.url), "utf8"));
const version = (await readFile(new URL("../../VERSION", import.meta.url), "utf8")).trim().replace(/^v/, "");
if (pkg.version !== version) throw Error("请先统一桌面版与 VERSION 版本号");
const temporary = await mkdtemp(join(tmpdir(), "infinite-canvas-desktop-"));
try {
    const pnpm = await import("pnpm/native-binary.mjs");
    for (const file of ["main.mjs", "cloud.mjs", "workbench.mjs", "tray.png", "preload.cjs"]) await cp(new URL(file, import.meta.url), join(temporary, file));
    await cp(new URL("update/", import.meta.url), join(temporary, "update"), { recursive: true });
    await cp(new URL("node_modules/semver/", import.meta.url), join(temporary, "node_modules/semver"), { recursive: true, dereference: true });
    await writeFile(join(temporary, "package.json"), JSON.stringify({ name: "infinite-canvas", productName: pkg.productName, version: pkg.version, type: "module", main: "main.mjs" }));
    await packager({
        dir: temporary, out: fileURLToPath(new URL("dist/", import.meta.url)), name: pkg.productName,
        appBundleId: "com.infinitecanvas.desktop", electronVersion: pkg.devDependencies.electron,
        asar: false, prune: false, overwrite: true,
        afterCopy: [async ({ buildPath }) => {
            // The packaged directory moves. Windows junctions from the isolated linker keep absolute targets.
            execFileSync(pnpm.resolveInstalledBinary(), ["--filter", "@basketikun/infinite-canvas", "deploy", "--prod", "--ignore-scripts", "--node-linker=hoisted", join(buildPath, "cli")], {
                cwd: fileURLToPath(new URL("../../", import.meta.url)), stdio: "inherit",
            });
        }],
    });
} finally {
    await rm(temporary, { recursive: true, force: true });
}
