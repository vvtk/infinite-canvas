import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { cadInputs } from "@infinite-canvas/shared/autocad";
import { sketchupInputs } from "@infinite-canvas/shared/sketchup";
import { feedbackLimits, type FeedbackDiagnostics } from "@infinite-canvas/shared/feedback";
import { cadDiagnostic } from "../native-operation.js";
import { cadRoot } from "../autocad/install.js";
import { sketchupRoot } from "../sketchup/install.js";

const stages = new Set(["fork", "create", "prepare", "resume", "begin", "tool", "confirm", "snapshot", "viewport", "reveal", "export", "connect", "open", "new", "convert", ...Object.keys(cadInputs), ...Object.keys(sketchupInputs)]);
const codes = new Set(["accessibility", "applescript", "lisp_load", "architecture", "automation", "busy", "dialog", "focus", "ok", "ambiguous", "cancelled", "connection", "extension", "invalid", "operation", "parameters", "pending", "permission", "receipt", "script", "storage", "switched", "open_rejected", "awaiting_target_activation", "wrong_document", "document_unknown", "instance_changed", "read_only", "unsaved", "save", "template", "missing", "authentication", "version", "image_size"]);
const installPhase = /^(?:(?:install|download-uv|download-source|python-install|venv-create|dependency-sync|mcp-check|extension-install)-(?:start|complete|failed)|ready-written)$/;

const installSources = new Set(["tuna", "tencent", "github", "pypi", "cache"]);
const cacheStates = new Set(["hit", "miss", "invalid"]);
const installReasons = new Map([
    ["network", "网络请求失败"], ["http", "HTTP 请求失败"], ["missing", "缺少兼容包"],
    ["storage", "磁盘或权限异常"], ["environment", "依赖或环境异常"], ["extract", "解压失败"],
]);

// 上游报错可能回显完整请求、提示词、路径和凭据。只输出受控的分类与状态，不拼接原始异常文本。
function reason(value: unknown) {
    const message = typeof value === "string" ? value : "";
    const status = message.match(/\b(?:HTTP|status(?: code)?)[:\s]+([45]\d\d)\b/i)?.[1];
    if (status) return `HTTP ${status}`;
    if (/timeout|timed out|超时/i.test(message)) return "超时";
    if (/unauthorized|forbidden|认证|鉴权/i.test(message)) return "认证失败";
    if (/quota|余额|额度/i.test(message)) return "额度不足";
    if (/rate.limit|限流/i.test(message)) return "限流";
    if (message.includes("Python 依赖与当前环境不兼容")) return "依赖不兼容";
    if (message.includes("网络请求失败")) return "网络请求失败";
    if (/checksum|校验/i.test(message)) return "校验失败";
    return message.match(/\b(?:ENOENT|EACCES|EPERM|ENOSPC|ENOTFOUND|ECONNRESET|ECONNREFUSED|ENETUNREACH|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT)\b/)?.[0] ?? "异常";
}

type Source = "model" | "agent" | "native" | "autocad" | "sketchup";
export function parseLine(source: Source, line: string) {
    if (source === "model") {
        const match = /^(\S+) (web search|image|audio|text|video|video-query|agent) (.+)$/.exec(line);
        if (match) return { time: match[1], detail: `模型 ${match[2]} ${reason(match[3])}` };
        return;
    }
    const row = JSON.parse(line);
    if (typeof row?.time !== "string") return;
    if (source === "agent") {
        if (row.event !== "codex-system-error") return;
        const status = Number.isInteger(row.statusCode) && row.statusCode >= 400 && row.statusCode <= 599 ? `HTTP ${row.statusCode}` : "";
        return { time: row.time, detail: `Agent ${status} ${reason(row.reason)}` };
    }
    if (source === "native") {
        if (!["autocad", "sketchup"].includes(row.software) || !stages.has(row.stage) || !codes.has(row.code) || !Number.isSafeInteger(row.attempt)) return;
        const diagnostic = cadDiagnostic.safeParse(row).data;
        const step = diagnostic ? ` step=${diagnostic.step}` : "";
        const number = diagnostic?.appleScriptNumber == null ? "" : ` osa=${diagnostic.appleScriptNumber}`;
        const fields = ["instanceMatched", "targetMatched", "openDispatched", "editDispatched", "receiptReceived"]
            .filter(key => typeof row[key] === "boolean").map(key => `${key}=${row[key]}`);
        if (diagnostic?.startupError) fields.push(`startupError=${diagnostic.startupError}`);
        if (diagnostic?.receiptFiles) fields.push(`receiptFiles=${diagnostic.receiptFiles}`);
        for (const key of ["openDispatchMs", "focusMs", "documentMs", "receiptMs"] as const) {
            if (diagnostic?.[key] !== undefined) fields.push(`${key}=${diagnostic[key]}`);
        }
        if (diagnostic?.windowState) fields.push(`window=${diagnostic.windowState}`);
        if (typeof row.operation === "string" && /^[a-f0-9]{16}$/.test(row.operation)) fields.push(`operation=${row.operation}`);
        if (Number.isSafeInteger(row.elapsedMs) && row.elapsedMs >= 0) fields.push(`elapsedMs=${row.elapsedMs}`);
        if (["unknown", "completed", "not_started"].includes(row.outcome)) fields.push(`outcome=${row.outcome}`);
        return { time: row.time, detail: [`${row.software} ${row.stage} ${row.code} attempt=${row.attempt}${step}${number}`, ...fields].join(" ") };
    }
    if (typeof row.phase !== "string" || !installPhase.test(row.phase)) return;
    const status = Number.isInteger(row.status) && row.status >= 100 && row.status <= 599 ? `HTTP ${row.status}`
        : installReasons.get(row.reason) ?? reason(row.reason || row.code || row.message);
    const mirror = installSources.has(row.source) ? ` source=${row.source}` : "";
    const attempt = [1, 2, 3].includes(row.attempt) ? ` attempt=${row.attempt}` : "";
    const cache = cacheStates.has(row.cache) ? ` cache=${row.cache}` : "";
    return { time: row.time, detail: `${source} ${row.phase}${mirror}${attempt}${cache}${row.phase.endsWith("failed") ? ` ${status}` : ""}` };
}

export async function feedbackDiagnostics(workspace: string, signal: AbortSignal): Promise<FeedbackDiagnostics> {
    const now = Date.now(), start = now - feedbackLimits.diagnosticDays * 86400000;
    const records: { text: string; bytes: number }[] = [];
    let incomplete = false, truncated = false, size = 0;
    // 文件可能跨版本、跨来源且时间交错。分批保留最新完整行，内存不随历史日志增长。
    function trim() {
        records.sort((a, b) => a.text < b.text ? 1 : a.text > b.text ? -1 : 0);
        while (size > feedbackLimits.logBytes) {
            size -= records.pop()!.bytes;
            truncated = true;
        }
    }
    async function read(source: Source, path: string) {
        signal.throwIfAborted();
        try {
            if (!(await lstat(path)).isFile()) { incomplete = true; return; }
            const input = createReadStream(path, { encoding: "utf8", signal });
            const lines = createInterface({ input, crlfDelay: Infinity });
            try {
                for await (const line of lines) {
                    if (!line.trim()) continue;
                    let entry;
                    try { entry = parseLine(source, line); } catch { incomplete = true; continue; }
                    if (!entry || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(entry.time)) { incomplete = true; continue; }
                    const time = Date.parse(entry.time);
                    if (!Number.isFinite(time) || new Date(time).toISOString() !== entry.time) { incomplete = true; continue; }
                    if (time < start || time > now) continue;
                    const text = `${entry.time} ${entry.detail}\n`;
                    const bytes = Buffer.byteLength(text);
                    records.push({ text, bytes });
                    size += bytes;
                    if (size >= feedbackLimits.logBytes * 2) trim();
                }
            } finally { input.destroy(); }
        } catch (error) {
            signal.throwIfAborted();
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") incomplete = true;
        }
    }
    const privateDir = join(workspace, "private");
    try {
        if ((await lstat(privateDir)).isDirectory()) {
            for (const source of ["model", "agent", "native"] as const) await read(source, join(privateDir, `${source}-diagnostics.log`));
        } else incomplete = true;
    } catch (error) {
        signal.throwIfAborted();
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") incomplete = true;
    }
    for (const [source, root] of [["autocad", cadRoot], ["sketchup", sketchupRoot]] as const) {
        try {
            if (!(await lstat(root)).isDirectory()) { incomplete = true; continue; }
            for (const entry of await readdir(root, { withFileTypes: true })) {
                if (entry.isDirectory() && /^(win32|darwin)-(x64|arm64)-[a-f0-9]{12}$/.test(entry.name)) {
                    await read(source, join(root, entry.name, "install-diagnostics.log"));
                }
            }
        } catch (error) {
            signal.throwIfAborted();
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") incomplete = true;
        }
    }
    trim();
    return { text: records.reverse().map(row => row.text).join(""), count: records.length, incomplete, truncated };
}
