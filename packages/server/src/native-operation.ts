import { createHash, randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { z, ZodError } from "zod";
import { join } from "node:path";
import { readDiskJson, writeDiskJson } from "./storage/records.js";

export const extensionStep = z.enum(["extension_loader", "extension_register", "extension_dependencies", "extension_auth",
    "extension_listen", "extension_publish", "extension_ready"]);
export const startupError = z.enum(["dependency", "syntax", "permission", "system", "runtime"]);
const duration = z.number().int().nonnegative().safe().optional();
export const cadDiagnostic = z.object({
    step: z.enum([...extensionStep.options, "extension_wait", "extension_version", "extension_handshake",
        "template_read", "file_launch", "copy_directory", "copy_file", "copy_verify", "copy_commit", "permissions", "instance", "startup", "activate", "focus", "focus_wait", "dialog", "windows", "keystroke", "lisp", "open_request", "document_wait", "document_identity", "writable", "receipt", "open_status", "bound"]),
    startupError: startupError.optional(),
    receiptFiles: z.enum(["no_output", "output_only"]).optional(),
    openDispatchMs: duration, focusMs: duration, documentMs: duration, receiptMs: duration,
    windowState: z.enum(["welcome", "empty", "untitled", "drawing"]).optional(),
    openDispatched: z.boolean().optional(),
    appleScriptNumber: z.number().int().nullish(),
});
export type CadDiagnostic = z.infer<typeof cadDiagnostic>;

export class NativeError extends Error {
    constructor(message: string, readonly code = "operation", readonly retryable = false, readonly notStarted = false,
        readonly diagnostic?: CadDiagnostic) { super(message); }
}

export function nativeFailure(error: unknown, stage: string, dispatched = false, opened = false) {
    const permission = error instanceof Error && "code" in error && (error.code === "EACCES" || error.code === "EPERM");
    const known = error instanceof NativeError ? error
        : error instanceof ZodError ? new NativeError(`工具参数无效，请检查 ${error.issues[0]?.path.join(".") || "输入字段"}。`, "parameters")
        : permission ? new NativeError("无权读写工作副本或本机连接组件。", "permission")
        : new NativeError("无法操作本机工作副本，请检查文件和项目归属。", "storage");
    return {
        message: known.message, diagnostic: known.diagnostic,
        code: known.code, stage, retryable: !opened && known.retryable,
        outcome: known.code === "receipt" || known.code === "script" ? "completed"
            : known.code === "pending" || opened || dispatched && !known.notStarted ? "unknown" : "not_started",
    };
}

// 只写服务端枚举和已校验的副本 ID，不记录请求参数、错误文本、审批或回执内容。
export function nativeTrace(directory: string, software: "autocad" | "sketchup", stage: string, model?: string, attempt = 1) {
    const started = performance.now();
    const flags: Partial<CadDiagnostic> & { instanceMatched?: boolean; targetMatched?: boolean; editDispatched?: boolean; receiptReceived?: boolean } = {};
    return {
        stage, model, flags, operationId: randomUUID() as string, possibleDispatch: false,
        async edit<T>(dispatch: () => Promise<T>) {
            this.possibleDispatch = true;
            flags.editDispatched = true;
            flags.receiptReceived = false;
            try {
                const result = await dispatch();
                flags.receiptReceived = true;
                return result;
            } catch (error) {
                if (error instanceof NativeError && error.notStarted) flags.editDispatched = false;
                throw error;
            }
        },
        finish(code: string, outcome?: string, diagnostic?: CadDiagnostic) {
            if (code === "instance_changed") flags.instanceMatched = false;
            if (["wrong_document", "awaiting_target_activation", "switched"].includes(code)) flags.targetMatched = false;
            if (outcome === "completed") flags.receiptReceived = true;
            const operation = hash(this.operationId).slice(0, 16);
            const row = { operation, elapsedMs: Math.round(performance.now() - started), ...flags, time: new Date().toISOString(), software, stage: this.stage, model: this.model, attempt, code, outcome, ...diagnostic,
                result: code !== "ok" ? "failed" : attempt > 1 ? "recovered" : "ok" };
            void appendFile(join(directory, "private", "native-diagnostics.log"), JSON.stringify(row) + "\n", { mode: 0o600 }).catch(() => {});
        },
    };
}

type Pending = { operationId: string; operation: string; resources: string[] };
type Result = { value?: unknown; bytes?: number };
type Receipt = { digest: string; ticket: string; outcome: "unknown" | "not_started" | "completed"; result?: Result; reason?: string };
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// 仅放行能证明目标互不相交的结构化写入。脚本、全图操作和保存依赖整个副本。
function resources(operation: string, input: unknown) {
    const data = input as { name?: string; id?: string | number; change?: { handles: string[]; layer?: string } };
    if ((operation === "layer" || operation === "create_layer") && data.name) return [hash(["layer", data.name.toLowerCase()])];
    if (operation === "edit" && data.change && !data.change.layer) return data.change.handles.map(h => hash(["handle", h.toLowerCase()]));
    if (["transform_component", "delete_component", "set_material"].includes(operation) && data.id !== undefined) return [hash(["component", String(data.id)])];
    return [];
}

// 原生机器锁串行更新索引；一个操作完成只移除自己的记录，迟到回执按派发票据核对。
export function nativePending(root: string, model: string, session: string) {
    const file = join(root, "pending", `${model}.json`);
    const receipt = (id: string) => join(root, "operations", `${id}.json`);
    const entries = async () => await readDiskJson<Pending[]>(file) ?? [];
    const clear = async (id: string) => writeDiskJson(file, (await entries()).filter(item => item.operationId !== id));
    async function resolve(id: string) {
        const row = await readDiskJson<Receipt>(receipt(id));
        if (!row || row.outcome !== "unknown") return row;
        const ack = await readDiskJson<{ outcome: string; value?: unknown }>(join(root, "acks", `${row.ticket}.json`));
        if (ack?.outcome === "completed" || ack?.outcome === "not_started") {
            row.outcome = ack.outcome;
            if (row.outcome === "completed") row.result = { value: ack.value };
            await writeDiskJson(receipt(id), row);
        }
        return row;
    }
    async function read() {
        let first: Pending | null = null;
        for (const item of await entries()) {
            const row = await resolve(item.operationId);
            if (!row || row.outcome === "unknown") first ??= item;
        }
        return first;
    }
    async function lookup(operationId: string, operation: string, input: unknown) {
        const digest = hash([session, model, operation, input]);
        const old = await resolve(operationId);
        if (old && old.digest !== digest) throw new NativeError("原操作参数或工作副本已改变。", "invalid");
        if (old?.outcome === "completed" && old.result) return { digest, completed: old.result, original: operationId };
        if (old?.outcome === "unknown") throw new NativeError(old.reason ?? "部分操作未确认，不重复执行。可查询当前状态并继续独立步骤。", "pending", true);
        const targets = resources(operation, input);
        for (const item of await entries()) {
            const row = await resolve(item.operationId);
            if (row?.outcome === "completed") {
                // 断线后首次取得的迟到回执也不能通过换 ID 重发。
                if (row.digest === digest && row.result) return { digest, completed: row.result, original: item.operationId };
                continue;
            }
            if (row?.outcome === "not_started") continue;
            if (!targets.length || !item.resources.length || targets.some(key => item.resources.includes(key))) {
                throw new NativeError(`上次 ${item.operation} 结果未确认，不能重复或执行依赖它的修改。可继续查询及独立步骤。`, "pending");
            }
        }
        return { digest, completed: undefined, original: operationId };
    }
    async function perform(operationId: string | undefined, operation: string, input: unknown,
        dispatch: (ticket: string) => Promise<unknown>, verify: () => Promise<number | undefined>): Promise<Result> {
        if (!operationId) throw new NativeError("缺少原生操作标识。", "invalid");
        const { digest, completed, original } = await lookup(operationId, operation, input);
        if (completed) {
            const bytes = await verify();
            if (original !== operationId) await writeDiskJson(receipt(operationId), await resolve(original));
            await clear(original);
            return { value: completed.value, bytes: bytes ?? completed.bytes };
        }
        const row: Receipt = { digest, ticket: randomUUID(), outcome: "unknown" };
        // 进入新的写入后，旧的已确认回执仅按原 ID 复用，不能把历史保存当成这次修改的保存。
        const pending: Pending[] = [];
        for (const item of await entries()) {
            if (item.operationId === operationId) continue;
            const previous = await readDiskJson<Receipt>(receipt(item.operationId));
            if (!previous || previous.outcome === "unknown") pending.push(item);
        }
        await writeDiskJson(receipt(operationId), row);
        await writeDiskJson(file, [...pending, { operation, operationId, resources: resources(operation, input) }]);
        try {
            const value = await dispatch(row.ticket);
            const result = { value, bytes: await verify() };
            await writeDiskJson(receipt(operationId), { ...row, outcome: "completed", result });
            await clear(operationId);
            return result;
        } catch (error) {
            if (error instanceof NativeError && error.notStarted) {
                await writeDiskJson(receipt(operationId), { ...row, outcome: "not_started" });
                await clear(operationId);
            } else {
                const confirmed = await resolve(operationId);
                if (confirmed?.outcome === "completed") throw new NativeError("已取得执行回执，需重新核实工作副本。", "receipt", true);
                if (confirmed?.outcome !== "not_started") {
                    row.reason = `部分操作未确认：${error instanceof NativeError ? error.message : "操作结果不明。"} 不重复执行，请核对现状并继续独立步骤。`;
                    await writeDiskJson(receipt(operationId), row);
                    // 结果未知仍保留回执屏障，但不能把需要用户处理的自动化错误变成可重试错误。
                    if (error instanceof NativeError && error.diagnostic) {
                        throw new NativeError(row.reason, "pending", error.retryable, false, error.diagnostic);
                    }
                    throw new NativeError(row.reason, "pending", true);
                }
                await clear(operationId);
            }
            throw error;
        }
    }
    return { read, lookup, perform };
}
