import { createHash, randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { ZodError } from "zod";
import { join } from "node:path";
import { readDiskJson, writeDiskJson } from "./storage/records.js";

export class NativeError extends Error {
    constructor(message: string, readonly code = "operation", readonly retryable = false, readonly notStarted = false) { super(message); }
}

export function nativeFailure(error: unknown, stage: string, uncertain: boolean) {
    const permission = error instanceof Error && "code" in error && (error.code === "EACCES" || error.code === "EPERM");
    const known = error instanceof NativeError ? error
        : error instanceof ZodError ? new NativeError(`工具参数无效，请检查 ${error.issues[0]?.path.join(".") || "输入字段"}。`, "parameters")
        : permission ? new NativeError("无权读写工作副本或本机连接组件。", "permission")
        : new NativeError("无法操作本机工作副本，请检查文件和项目归属。", "storage");
    return {
        message: uncertain ? `操作结果待核实：${known.message} 请检查工作副本后手动重新连接。` : known.message,
        code: uncertain ? "pending" : known.code, stage, retryable: !uncertain && known.retryable,
        outcome: uncertain || known.code === "pending" ? "unknown" : (known.code === "receipt" || known.code === "script") ? "completed" : "not_started",
    };
}

// 只写服务端枚举和已校验的副本 ID，不记录请求参数、错误文本、审批或回执内容。
export function nativeTrace(directory: string, software: "autocad" | "sketchup", stage: string, model?: string, attempt = 1) {
    return {
        stage, model,
        finish(code: string, outcome?: string) {
            const row = { time: new Date().toISOString(), software, stage: this.stage, model: this.model, attempt, code, outcome,
                result: code !== "ok" ? "failed" : attempt > 1 ? "recovered" : "ok" };
            void appendFile(join(directory, "private", "native-diagnostics.log"), JSON.stringify(row) + "\n", { mode: 0o600 }).catch(() => {});
        },
    };
}

export type Pending = { session: string; model: string; operation: string; operationId?: string };
type Result = { value?: unknown; bytes?: number };
type Receipt = { digest: string; ticket: string; outcome: "unknown" | "not_started" | "completed"; result?: Result };

// 每次实际派发使用新票据。工具参数只存摘要；迟到的旧桥接回执不能确认下一次派发。
export function nativePending(root: string, model: string, session: string) {
    const file = join(root, "pending", `${model}.json`);
    const receipt = (id: string) => join(root, "operations", `${id}.json`);
    const clear = () => writeDiskJson(file, null);
    const start = (operation: string, operationId?: string) => writeDiskJson(file, { session, model, operation, operationId });
    async function resolve(id: string) {
        const row = await readDiskJson<Receipt>(receipt(id));
        if (!row || row.outcome !== "unknown") return row;
        const ack = await readDiskJson<{ outcome: string; value?: unknown }>(join(root, "acks", `${row.ticket}.json`));
        if (ack?.outcome === "completed") return { ...row, outcome: "completed" as const, result: { value: ack.value } };
        if (ack?.outcome === "not_started") return { ...row, outcome: "not_started" as const };
        return row;
    }
    async function read() {
        const pending = await readDiskJson<Pending>(file);
        if (pending?.operationId && pending.session === session && pending.model === model) {
            const row = await resolve(pending.operationId);
            if (row && row.outcome !== "unknown") return null;
        }
        return pending;
    }
    async function lookup(operationId: string, operation: string, input: unknown) {
        const digest = createHash("sha256").update(JSON.stringify([session, model, operation, input])).digest("hex");
        const old = await resolve(operationId);
        if (old && old.digest !== digest) throw new NativeError("原操作参数或工作副本已改变。", "invalid");
        if (old && old.outcome !== "not_started" && !(old.outcome === "completed" && old.result)) throw new NativeError("操作结果待核实，不能重复执行。", "pending");
        return { digest, completed: old?.outcome === "completed" ? old.result : undefined };
    }
    async function perform(operationId: string | undefined, operation: string, input: unknown,
        dispatch: (ticket: string) => Promise<unknown>, verify: () => Promise<number | undefined>): Promise<Result> {
        if (!operationId) throw new NativeError("缺少原生操作标识。", "invalid");
        const { digest, completed } = await lookup(operationId, operation, input);
        if (completed) {
            const bytes = await verify();
            return { value: completed.value, bytes: completed.bytes ?? bytes };
        }
        const row: Receipt = { digest, ticket: randomUUID(), outcome: "unknown" };
        await writeDiskJson(receipt(operationId), row);
        await start(operation, operationId);
        try {
            const value = await dispatch(row.ticket);
            const result = { value, bytes: await verify() };
            await writeDiskJson(receipt(operationId), { ...row, outcome: "completed", result });
            await clear();
            return result;
        } catch (error) {
            if (error instanceof NativeError && error.notStarted) {
                await writeDiskJson(receipt(operationId), { ...row, outcome: "not_started" });
                await clear();
            } else {
                const confirmed = await resolve(operationId);
                if (confirmed?.outcome === "completed") {
                    throw new NativeError("已取得执行回执，需重新核实工作副本。", "receipt", true);
                }
                if (confirmed?.outcome !== "not_started") {
                    throw new NativeError(`操作结果待核实：${error instanceof NativeError ? error.message : "操作结果不明。"}请检查工作副本后手动重新连接。`, "pending");
                }
            }
            throw error;
        }
    }
    return { read, start, clear, lookup, perform };
}
