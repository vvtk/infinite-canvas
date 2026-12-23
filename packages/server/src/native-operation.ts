import { join } from "node:path";
import { readDiskJson, writeDiskJson } from "./storage/records.js";

export class NativeError extends Error {
    constructor(message: string, readonly code = "operation", readonly retryable = false) { super(message); }
}

export function nativeFailure(error: unknown, stage: string, uncertain: boolean) {
    const known = error instanceof NativeError ? error : new NativeError("无法操作本机工作副本，请检查文件和项目归属。", "storage");
    return {
        message: uncertain ? `操作结果待核实：${known.message} 请检查工作副本后手动重新连接。` : known.message,
        code: uncertain ? "pending" : known.code, stage, retryable: !uncertain && known.retryable,
        outcome: uncertain ? "unknown" : "not_started",
    };
}

export type Pending = { session: string; model: string; operation: string };

// 文件身份来自已验证的服务端映射，不使用客户端提供的路径。机器锁保护读写顺序。
export function nativePending(root: string, model: string, session: string) {
    const file = join(root, "pending", `${model}.json`);
    return {
        read: () => readDiskJson<Pending>(file),
        start: (operation: string) => writeDiskJson(file, { session, model, operation }),
        clear: () => writeDiskJson(file, null),
    };
}
