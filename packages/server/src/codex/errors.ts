type RecordLike = Record<string, unknown>;

const asRecord = (value: unknown): RecordLike => value && typeof value === "object" ? value as RecordLike : {};

function text(value: unknown) {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function safeText(value: unknown) {
    return text(value)
        ?.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
        .replace(/(authorization|api[-_ ]?key|token|password)\s*[:=]\s*\S+/gi, "$1=[REDACTED]")
        .replace(/data:[^,\s]+,[^\s]+/gi, "[DATA URL]")
        .slice(0, 500);
}

function statusCode(value: unknown) {
    if (typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599) return value;
    if (typeof value === "string") {
        const match = value.match(/\b([45]\d{2})\b/);
        if (match) return Number(match[1]);
    }
}

export type CodexSystemError = {
    statusCode?: number;
    reason?: string;
    requestId?: string;
};

export function parseCodexSystemError(status: unknown): CodexSystemError {
    const root = asRecord(status);
    const error = asRecord(root.error);
    const details = asRecord(root.details);
    const sources = [root, error, details];
    const find = (keys: string[]) => sources.map(source => keys.map(key => source[key])).flat().find(value => value !== undefined);
    const statusCodeValue = sources.map(source => ["http_status_code", "httpStatusCode", "status_code", "statusCode", "status", "code"].map(key => statusCode(source[key]))).flat().find(Boolean);
    return {
        statusCode: statusCodeValue,
        reason: safeText(find(["message", "reason", "detail", "error_message", "errorMessage"])),
        requestId: safeText(find(["request_id", "requestId", "trace_id", "traceId", "x_request_id", "xRequestId"])),
    };
}

export function codexRequestTooLarge(value: unknown) {
    const error = asRecord(value);
    const message = typeof value === "string" ? value : text(error.message) ?? "";
    return /\b(?:unexpected status|HTTP)\s+413\b|\b413 (?:Payload|Request Entity|Content) Too Large\b/i.test(message)
        || parseCodexSystemError(error).statusCode === 413
        || Object.values(asRecord(error.codexErrorInfo)).some(detail => parseCodexSystemError(detail).statusCode === 413);
}

export function codexSystemErrorMessage(error: CodexSystemError) {
    const suffix = [error.reason, error.requestId && `追踪 ID：${error.requestId}`].filter(Boolean).join("；");
    const detail = suffix ? `：${suffix}` : "";
    if (error.statusCode === 503) return `Codex 服务暂时不可用（HTTP 503）${detail}`;
    if (error.statusCode === 403) return `Codex 请求被拒绝（HTTP 403），请检查模型授权或渠道权限${detail}`;
    if (error.statusCode) return `Codex 服务返回 HTTP ${error.statusCode}${detail}`;
    return error.reason ? `Codex 线程运行异常：${error.reason}${error.requestId ? `（追踪 ID：${error.requestId}）` : ""}` : "Codex 线程运行异常";
}
