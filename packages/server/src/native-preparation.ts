import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { NativeError } from "./native-operation.js";
import { readDiskJson, writeDiskJson } from "./storage/records.js";

type Intent = { operationId?: string; source?: "auto" | "blank" | "pick"; existing?: boolean };
type Preparation = { id: string; scope: string; source?: string | null; copied?: boolean; dxfKey?: string; templateDigest?: string };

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
type Opening = Intent & { operationId: string; phase: "prepared" | "sent" | "bound"; pid?: number; instance?: string };
export async function nativeOpening(root: string, context: object, intent: Intent, model?: string) {
    const key = createHash("sha256").update(JSON.stringify([context, model])).digest("hex");
    const path = join(root, "openings", `${key}.json`);
    const previous = await readDiskJson<Opening>(path);
    // A plain “continue” can follow a pick/blank request. An explicit change of source is a new intent.
    const changedSource = intent.source && intent.source !== "auto" && intent.source !== previous?.source;
    const reuse = previous && (previous.operationId === intent.operationId ||
        (model ? previous.phase !== "bound" : !changedSource));
    const row: Opening = reuse ? previous : {
        operationId: intent.operationId ?? randomUUID(), source: intent.source, existing: intent.existing, phase: "prepared",
    };
    const save = async (phase: Opening["phase"]) => {
        row.phase = phase;
        await writeDiskJson(path, row);
    };
    return { row, save };
}
