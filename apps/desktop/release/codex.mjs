import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packages, distribution, version } from "../../../packages/server/src/codex/packages.ts";
import { connectR2 } from "./r2.mjs";

const upload = await connectR2(true);
if (!upload) throw Error("请先配置 R2");
const dir = await mkdtemp(join(tmpdir(), "canvas-codex-"));
try {
    for (const platform of Object.keys(packages)) {
        const { official, sha256, file } = distribution(platform);
        const response = await fetch(official);
        if (!response.ok) throw Error(`${file} HTTP ${response.status}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw Error(`${file} 校验失败`);
        const path = join(dir, file);
        await writeFile(path, bytes);
        await upload(`codex/${version}`, file, path, { packageName: file, sha256, size: bytes.length });
    }
} finally { await rm(dir, { recursive: true, force: true }); }
