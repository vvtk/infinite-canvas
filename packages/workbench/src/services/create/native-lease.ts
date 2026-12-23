import { getSessionSignal } from "@workbench/features/llmroam/session-context";
import { LocalAgentError, localRequest } from "../agent/local";

export function nativeErrorStatus(error: unknown) {
    if (!(error instanceof LocalAgentError)) return "连接失败";
    switch (error.code) {
        case "pending": return "操作结果待核实";
        case "busy": return "软件繁忙";
        case "extension": case "authentication": return "扩展需要更新";
        case "switched": return "当前活动文件不匹配";
        case "ambiguous": return "无法确定软件实例";
        case "permission": return "权限不足";
        case "cancelled": return "已取消";
        default: return "连接失败";
    }
}

async function nativeRequest(app: string, body: object, signal: AbortSignal) {
    try { return await localRequest(app, body, signal); }
    catch (error) {
        signal.throwIfAborted();
        if (error instanceof LocalAgentError) throw error;
        throw disconnected();
    }
}
function disconnected() {
    return Object.assign(new LocalAgentError("本机连接中断"), { code: "connection", retryable: true });
}

export async function nativeLease<Reply>(app: "autocad" | "sketchup", session: string, signal: AbortSignal, status?: (text: string) => void) {
    const controller = new AbortController();
    const active = AbortSignal.any([signal, controller.signal, getSessionSignal()]);
    // Queue before fetching: pending sessions must not occupy every HTTP connection.
    await new Promise<void>((ready, reject) => {
        void navigator.locks.request(`canvas-${app}`, { signal: active }, () => new Promise<void>(release => {
            if (active.aborted) { reject(active.reason); release(); return; }
            active.addEventListener("abort", () => release(), { once: true });
            ready();
        })).catch(reject);
    });
    const response = await nativeRequest(`${app}/lock`, { session }, active).catch(error => { controller.abort(); throw error; });
    if (!response.body) { controller.abort(); throw disconnected(); }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let token = "";
    try {
        while (!token.includes("\n")) {
            const part = await reader.read();
            if (part.done) throw disconnected();
            token += part.value;
        }
    } catch { controller.abort(); signal.throwIfAborted(); throw disconnected(); }
    const receive = async () => {
        let buffer = token.slice(token.indexOf("\n") + 1);
        token = token.split("\n")[0];
        while (!active.aborted) {
            const lines = buffer.split("\n");
            buffer = lines.pop()!;
            for (const line of lines) status?.(line);
            const part = await reader.read();
            if (part.done) break;
            buffer += part.value;
        }
    };
    void receive().catch(() => {}).finally(() => controller.abort());
    return {
        close: () => controller.abort(),
        async request(action: string, args: Record<string, unknown> = {}): Promise<Reply> {
            try {
                const reply = await nativeRequest(app, { ...args, session, action, lease: token.trim() }, active);
                return await reply.json();
            } catch (error) {
                signal.throwIfAborted();
                if (error instanceof LocalAgentError) throw error;
                throw disconnected();
            }
        },
    };
}
