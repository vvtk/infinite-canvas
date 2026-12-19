import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const platforms = {
    "win32-x64": ["x86_64-pc-windows-msvc.zip", "dd9d6d6554bfab265bfa98aa8e8a406c5c3a7b97582f93de1f4d48d9154a0395"],
    "darwin-arm64": ["aarch64-apple-darwin.tar.gz", "2b25be1af546be330b340b0a76b99f989daa6d92678fdffb87438e661e9d88fb"],
    "darwin-x64": ["x86_64-apple-darwin.tar.gz", "6b91ae3de155f51bd1f5b74814821c79f016a176561f252cd9ddfb976939af2e"],
};
const windows = process.platform === "win32";
const platform = `${process.platform}-${process.arch}`;
const [repo, commit, checksum] = windows
    ? ["AnCode666/multiCAD-mcp", "d724ee4cbc49dffc0f51f61608d02dbc5e1ed3a8", "a0eb9f99b0c40ad8b062ea88c5c7faa518e8438fb30a3be1185edc66589acd2e"]
    : ["medjbilou/autocad-mac-mcp", "f6375ec82aed94e966e08f8bd708b472b5132154", "e43d50e6f65ddfa381dcd97f735414c8a508670ac1fbcd0f07e4060cebfca73e"];
export const cadRoot = join(homedir(), ".infinite-canvas", "autocad");
export class CadError extends Error {}

// 由桌面宿主传入只读资源目录；不在项目目录查找解释器、配置或脚本。
export async function runtime(confirm: () => Promise<boolean>, signal: AbortSignal) {
    const assets = process.env.INFINITE_CANVAS_CAD;
    if (!assets || !Object.hasOwn(platforms, platform)) throw new CadError("仅支持 Windows x64 和 macOS 桌面版");
    const [archive, uvDigest] = platforms[platform as keyof typeof platforms];
    const requirements = join(assets, `${platform}.txt`);
    const version = createHash("sha256").update(commit).update(uvDigest).update(await readFile(requirements)).digest("hex").slice(0, 12);
    const cwd = join(cadRoot, `${platform}-${version}`);
    const source = join(cwd, `${repo.split("/")[1]}-${commit}`, windows ? "src" : "");
    const python = join(cwd, "env", windows ? "Scripts/python.exe" : "bin/python");
    const marker = join(cwd, "ready");
    const launch = { command: python, cwd, args: ["-I", "-B", "-X", "utf8", join(assets, "bridge.py"), source] };
    if (await Promise.all([marker, python, join(source, "server.py")].map(file => access(file))).then(() => true, () => false)) return launch;
    if (!await confirm()) throw new CadError("已取消安装 AutoCAD 连接组件");
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    const env: NodeJS.ProcessEnv = { ...process.env, UV_PYTHON_INSTALL_DIR: join(cwd, "python"), UV_CACHE_DIR: join(cwd, "cache") };
    for (const key of Object.keys(env)) if (/^(UV_|PIP_|PYTHON)/i.test(key) && !["UV_CACHE_DIR", "UV_PYTHON_INSTALL_DIR"].includes(key)) delete env[key];
    const options = { signal, cwd, env, windowsHide: true };
    async function extract(url: string, name: string, digest: string) {
        const res = await fetch(url, { signal });
        if (!res.ok) throw new CadError(`组件下载失败 HTTP ${res.status}，请检查网络后重试`);
        const bytes = Buffer.from(await res.arrayBuffer());
        if (createHash("sha256").update(bytes).digest("hex") !== digest) throw new CadError("AutoCAD 组件校验失败，未运行");
        await writeFile(join(cwd, name), bytes);
        const tar = windows ? join(process.env.SystemRoot!, "System32", "tar.exe") : "/usr/bin/tar";
        await run(tar, ["-xf", name], options);
    }
    try {
        await extract(`https://github.com/astral-sh/uv/releases/download/0.11.16/uv-${archive}`, archive, uvDigest);
        await extract(`https://codeload.github.com/${repo}/zip/${commit}`, "source.zip", checksum);
        const uv = join(cwd, windows ? "uv.exe" : `uv-${archive.replace(".tar.gz", "")}/uv`);
        const execute = (...args: string[]) => run(uv, ["--no-config", "--quiet", ...args], options);
        await execute("python", "install", "3.12.13", "--no-bin");
        await execute("venv", "--clear", "--managed-python", "--python", "3.12.13", "env");
        await execute("pip", "sync", "--python", python, "--require-hashes", "--only-binary", ":all:", requirements);
        await run(python, [...launch.args, "--check"], options);
        await writeFile(marker, version);
        return launch;
    } catch (error) {
        if (error instanceof CadError) throw error;
        throw new CadError("AutoCAD 连接组件安装未完成，请检查 GitHub、PyPI 网络及磁盘空间后重试");
    }
}
