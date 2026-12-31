import { hostInstalling } from "@workbench/stores/use-install-store";
import { getSessionSignal } from "@workbench/features/llmroam/session-context";
import { LocalAgentError, localRequest } from "../agent/local";

export type NativeIntent = { source?: "auto" | "blank" | "pick"; existing?: boolean };
export const nativeAttempts = 3;

export async function nativeRetry<T>(signal: AbortSignal, perform: (attempt: number) => Promise<T>) {
    for (let attempt = 1; ; attempt++) {
        signal.throwIfAborted();
        try { return await perform(attempt); }
        catch (error) {
            signal.throwIfAborted();
            if (!(error instanceof LocalAgentError) || !error.retryable) throw error;
            if (attempt === nativeAttempts) {
                error.message = `已尝试 ${attempt} 次，自动恢复未成功，已保留当前会话。${error.message}`;
                throw error;
            }
        }
    }
}

export async function nativeAction<T>(signal: AbortSignal, acquire: (status: (text: string) => void) => Promise<{ close(): void; request(action: string, args: Record<string, unknown>): Promise<T> }>,
    action: "create" | "resume" | "export" | "reveal", args: Record<string, unknown>, status: (text: string) => void) {
    const operationId = crypto.randomUUID();
    const perform = async (attempt: number) => {
        const recovering = attempt > 1 ? `正在恢复连接（${attempt}/${nativeAttempts}）` : undefined;
        if (recovering) status(recovering);
        const lease = await acquire(text => status(recovering ? `${recovering}：${text}` : text));
        try { return await lease.request(action, { ...args, operationId, attempt }); }
        finally { lease.close(); }
    };
    return action === "resume" || action === "create" ? nativeRetry(signal, perform) : perform(1);
}

export function nativeErrorStatus(error: unknown) {
    if (!(error instanceof LocalAgentError)) return "连接失败";
    switch (error.code) {
        case "pending": return "部分操作未确认";
        case "unsaved": return "当前文件有未保存修改";
        case "connection": case "receipt": return "自动恢复未成功";
        case "installing": return "连接组件正在安装";
        case "busy": return error.stage === "connect" ? error.message : "软件繁忙";
        case "dialog": return "请处理 AutoCAD 弹窗";
        case "focus": return "无法确认 AutoCAD 前台窗口";
        case "applescript": return "自动化脚本执行失败";
        case "lisp_load": return "请检查 AutoCAD 脚本加载提示";
        case "architecture": return "请换用 ARM64 版无限画布";
        case "template": case "document_unknown":
        case "extension": case "authentication": return error.message;
        case "awaiting_target_activation": return "请激活 SketchUp 工作副本";
        case "open_rejected": return "工作副本打开失败";
        case "instance_changed": return "软件实例已改变，请重新确认";
        case "read_only": return "目标图纸为只读";
        case "wrong_document":
        case "switched": return "当前活动文件不匹配";
        case "ambiguous": return "无法确定软件实例";
        case "automation": return "需要自动化权限";
        case "accessibility": return "需要辅助功能权限";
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

let leases = 0;
export const nativeBusy = () => leases > 0;

export async function nativeLease<Reply>(app: "autocad" | "sketchup", session: string, signal: AbortSignal, status?: (text: string) => void) {
    const controller = new AbortController();
    const active = AbortSignal.any([signal, controller.signal, getSessionSignal()]);
    active.throwIfAborted();
    leases++;
    active.addEventListener("abort", () => { leases--; }, { once: true });
    // Queue before fetching: pending sessions must not occupy every HTTP connection.
    await new Promise<void>((ready, reject) => {
        void navigator.locks.request(`canvas-${app}`, { signal: active }, () => new Promise<void>(release => {
            if (active.aborted) { reject(active.reason); release(); return; }
            active.addEventListener("abort", () => release(), { once: true });
            ready();
        })).catch(error => { controller.abort(); reject(error); });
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
                if (["create", "prepare", "begin", "resume"].includes(action) && hostInstalling(app)) {
                    const label = app === "autocad" ? "AutoCAD" : "SketchUp";
                    throw Object.assign(new LocalAgentError(`${label} 连接组件正在安装，请安装完成后重试。`), {
                        code: "installing", stage: "connect", outcome: "not_started", retryable: false,
                    });
                }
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
