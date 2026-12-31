import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, constants, copyFile, lstat, mkdir, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { NativeError, type CadDiagnostic } from "./native-operation.js";
import { readDiskJson, writeDiskJson } from "./storage/records.js";

export async function fingerprint(file: string) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest("hex");
}

// Only before copied is committed. After dispatch the working file may legitimately differ.
export async function prepareNativeCopy(target: string, source: string | undefined, verify: (path: string) => Promise<unknown>,
    flags: Partial<CadDiagnostic>) {
    const folder = dirname(target);
    const conflict = () => new NativeError("工作副本目录或文件已改变，未覆盖已有内容。", "switched");
    flags.step = "copy_directory";
    if (relative(dirname(folder), await realpath(dirname(folder)))) throw conflict();
    try { await mkdir(folder, { mode: 0o700 }); }
    catch (error: any) { if (error.code !== "EEXIST") throw error; }
    if (!(await lstat(folder)).isDirectory() || relative(folder, await realpath(folder))) throw conflict();
    const entries = await readdir(folder);
    if (entries.some(name => !source || name !== basename(target))) throw conflict();
    if (source) {
        flags.step = "copy_verify";
        await verify(source);
        if (!entries.length) {
            flags.step = "copy_file";
            await copyFile(source, target, constants.COPYFILE_EXCL);
        }
        flags.step = "copy_verify";
        await verify(target);
        const digest = await fingerprint(source);
        if (digest !== await fingerprint(target)) throw conflict();
        return digest;
    }
}

type Intent = { operationId?: string; source?: "auto" | "blank" | "pick"; existing?: boolean };
type Preparation = { id: string; scope: string; source?: string | null; copied?: boolean; dxfKey?: string; templateDigest?: string; fileIdentity?: string };

const blankDigests = {
    "blank.dwg": "a48342ef123ebe1a5b9c3775adb703cddf5c2a69296f7d482d309460f3640e7e",
    "blank-2024.skp": "ff6e309189d818003908586e05b50749a5844ac54f3df9889134444a418d06f9",
    "blank.skp": "2c07de55afca1e395aa1c28ebc2b5b46d691355acf4023e685383e1da5b22446",
};

// Only for a new, unbound Mac copy. Never restore the template over user edits.
export async function prepareMacBlank(kind: "dwg" | "skp", target: string, prep: Awaited<ReturnType<typeof nativePreparation>>,
    verify: (path: string) => Promise<unknown>, flags: Partial<CadDiagnostic>, sketchupMajor = 0) {
    // SketchUp 2024 blocks activation on the 2018 warning and rejects our 2025 template.
    const name = kind === "dwg" ? "blank.dwg" : sketchupMajor >= 24 ? "blank-2024.skp" : "blank.skp";
    const digest = blankDigests[name];
    if (!prep.row.copied) {
        flags.step = "template_read";
        const assets = kind === "dwg" ? process.env.INFINITE_CANVAS_CAD : process.env.INFINITE_CANVAS_SKETCHUP;
        const template = join(assets ?? "", name);
        try {
            if (!assets) throw new Error();
            await verify(template);
            if (await fingerprint(template) !== digest) throw new Error();
        } catch {
            throw new NativeError(`内置空白 ${kind.toUpperCase()} 模板缺失、损坏或无法读取，请重新安装无限画布。`, "template");
        }
        await prepareNativeCopy(target, template, verify, flags);
    }
    flags.step = "copy_verify";
    await verify(target);
    const stat = await lstat(target, { bigint: true });
    const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
    if (prep.row.copied && prep.row.fileIdentity !== identity || await fingerprint(target) !== digest) {
        throw new NativeError("空白工作副本已改变，请重新确认目标文件。", "switched");
    }
    flags.step = "writable";
    await access(target, constants.W_OK);
    if (!prep.row.copied) {
        flags.step = "copy_commit";
        Object.assign(prep.row, { copied: true, fileIdentity: identity });
        await prep.save();
    }
    delete flags.step;
}

// 仅本机私有目录保存选取结果；重试不得重新根据前台文件选择目标。
export async function nativePreparation(root: string, intent: Intent, context: object) {
    if (!intent.operationId) throw new NativeError("缺少工作副本准备标识。", "invalid");
    const file = join(root, "preparations", `${intent.operationId}.json`);
    const scope = JSON.stringify([context, intent.source, intent.existing]);
    const row: Preparation = await readDiskJson<Preparation>(file) ?? { id: randomUUID(), scope };
    if (row.scope !== scope) throw new NativeError("工作副本准备请求已改变。", "invalid");
    const save = () => writeDiskJson(file, row);
    await save();
    async function select(active: () => Promise<{ path?: string; modified?: boolean }>, pick: () => Promise<string>) {
        if (row.source === undefined) {
            const current = !intent.source || intent.source === "auto" ? await active() : undefined;
            if (current?.modified) throw new NativeError("当前文件有未保存修改，请保存后在原对话继续。", "unsaved");
            const choose = intent.source === "pick" || current && !current.path && intent.existing;
            row.source = choose ? await pick() || null : current?.path || "";
            await save();
        }
        if (row.source === null) throw new NativeError("已取消选择文件。", "cancelled");
        return row.source;
    }
    return { row, select, save };
}

// A lease or HTTP request may end after the desktop received open. A new chat turn
// has a different request ID, but must continue the same private copy and dispatch.
type Opening = Intent & { operationId: string; phase: "prepared" | "sent" | "activated" | "bound"; pid?: number; instance?: string; launched?: boolean };
export async function nativeOpening(root: string, context: object, intent: Intent, model?: string) {
    const key = createHash("sha256").update(JSON.stringify([context, model])).digest("hex");
    const path = join(root, "openings", `${key}.json`);
    const previous = await readDiskJson<Opening>(path);
    // A plain “continue” can follow a pick/blank request. An explicit change of source is a new intent.
    const changedSource = intent.source && intent.source !== "auto" && intent.source !== previous?.source;
    const freshBlank = previous?.phase === "bound" && intent.source === "blank";
    const reuse = previous && (previous.operationId === intent.operationId ||
        (model ? previous.phase !== "bound" : !changedSource && !freshBlank));
    const row: Opening = reuse ? previous : {
        operationId: intent.operationId ?? randomUUID(), source: intent.source, existing: intent.existing, phase: "prepared",
    };
    const save = async (phase: Opening["phase"]) => {
        row.phase = phase;
        await writeDiskJson(path, row);
    };
    return { row, save };
}
