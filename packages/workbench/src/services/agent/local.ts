import { storage } from "../storage/runtime";

export const requestTooLarge = "请求内容过大（HTTP 413）。请减少附图，或先压缩上下文；若仍失败，请新建对话继续。";

export class LocalAgentError extends Error {
    status?: number;
    code?: string;
    stage?: string;
    retryable?: boolean;
    outcome?: "not_started" | "completed" | "unknown";
}
export async function localRequest(action: string, body?: unknown, signal?: AbortSignal) {
    if (storage.kind !== "server") throw new LocalAgentError("Codex 需要桌面端或 CLI 本地服务");
    const response = await fetch(`/api/agent/${action}`, {
        method: body === undefined ? "GET" : "POST", signal,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!response.ok) {
        const data = await response.json().catch(() => null);
        if (action === "show-credential" && response.status === 404 && !data?.message) {
            throw new LocalAgentError("当前本地服务不支持查看渠道信息，请退出并重新启动桌面客户端");
        }
        throw Object.assign(new LocalAgentError(response.status === 413 ? requestTooLarge : data?.message || "本地服务请求失败，请检查连接"), {
            status: response.status, code: data?.code, stage: data?.stage, retryable: data?.retryable === true, outcome: data?.outcome,
        });
    }
    return response;
}

export async function streamAgent(action: "fork" | "run" | "install" | "goal", body: unknown, receive: (event: any) => Promise<void> | void, signal?: AbortSignal) {
    const controller = new AbortController();
    const active = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    try {
        const response = await localRequest(action, body, active);
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
            const { done, value } = await reader.read();
            if (done) throw new LocalAgentError("本地 Codex 连接已断开");
            const lines = (buffer + decoder.decode(value, { stream: true })).split("\n");
            buffer = lines.pop()!;
            for (const line of lines) {
                active.throwIfAborted();
                const event = JSON.parse(line);
                if (event.type === "error") throw new LocalAgentError(event.message);
                if (event.type === "completed") return;
                await receive(event);
            }
        }
    } finally { controller.abort(); }
}
