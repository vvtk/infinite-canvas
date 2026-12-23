import { getSessionSignal } from "@workbench/features/llmroam/session-context";
import { LocalAgentError, localRequest } from "../agent/local";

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
            active.addEventListener("abort", () => release(), { once: true });
            ready();
        })).catch(reject);
    });
    const response = await nativeRequest(`${app}/lock`, { session }, active).catch(error => { controller.abort(); throw error; });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let token = "";
    try {
        while (!token.includes("\n")) {
            const part = await reader.read();
            if (part.done) throw disconnected();
            token += part.value;
        }
    } catch { controller.abort(); signal.throwIfAborted(); throw disconnected(); }
    if (status) {
        const receive = async () => {
            let buffer = token.slice(token.indexOf("\n") + 1);
            token = token.split("\n")[0];
            while (!active.aborted) {
                const lines = buffer.split("\n");
                buffer = lines.pop()!;
                for (const line of lines) status(line);
                const part = await reader.read();
                if (part.done) break;
                buffer += part.value;
            }
        };
        void receive().catch(() => {}).finally(() => controller.abort());
    }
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
