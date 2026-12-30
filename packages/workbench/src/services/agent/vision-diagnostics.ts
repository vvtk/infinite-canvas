import type { AgentVisionReport } from "@infinite-canvas/shared/agent-runtime";
import { storage } from "../storage/runtime";
import { localRequest } from "./local";

// Web 删除时使未完成的轮次失效，已开始的写入按会话串行，避免旧统计在删除后重新出现。
const current = new Map<string, symbol>();
const writes = new Map<string, Promise<void>>();
function enqueue(key: string, write: () => Promise<unknown>) {
    const next = (writes.get(key) ?? Promise.resolve()).then(write).then(() => {}, () => {}).finally(() => {
        if (writes.get(key) === next) writes.delete(key);
    });
    writes.set(key, next);
    return next;
}

export function beginVisionReport(key: string) {
    if (storage.kind === "server") return (report: AgentVisionReport) => {
        void localRequest("vision-diagnostics", report).catch(() => {});
    };
    const id = Symbol();
    current.set(key, id);
    return (report: AgentVisionReport) => {
        if (current.get(key) !== id) return;
        current.delete(key);
        void enqueue(key, async () => storage.agentVision?.setItem(key, report));
    };
}

export function removeVisionReport(key: string) {
    current.delete(key);
    return enqueue(key, async () => storage.agentVision?.removeItem(key));
}
