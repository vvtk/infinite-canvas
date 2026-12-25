import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Express } from "express";
import type { FsStorage } from "../storage/fs-storage.js";
import { agentSettingsKey } from "@infinite-canvas/shared/agent-runtime";
import { desktopChannels, findChannelGroup } from "../models/channels.js";
import { accountChannelPrefix } from "@infinite-canvas/shared/models";
import { feedbackDiagnostics } from "./feedback-diagnostics.js";
import { requestSignal } from "./request-signal.js";

const site = "https://canvas.llmroam.com";
const getPaths = /^\/api\/(?:auth\/session|sync\/changes|media\/[\w-]+\/(?:url|content)|account\/(?:overview|usage)|system-channel|library\/(?:settings|prompt-sources|media\/[\w-]+|(?:prompts|tutorials|assets|skills)(?:\/[\w-]+)?))$/;
const postPaths = /^\/api\/(?:auth\/(?:logout|credentials|revoke-credentials)|feedback|ai-events|sync\/records|media\/(?:uploads|[\w-]+\/(?:complete|upload)))$/;

/** Only the Electron workbench receives the per-launch header. Never forward local request headers. */
export function mountDesktopCloud(app: Express, storage: FsStorage) {
    let secret: string | undefined;
    let session: string | null = null;
    const uploads = new Map<string, URL>();
    let lifetime = new AbortController();
    function rotate(next: string | null) {
        uploads.clear();
        desktopChannels.delete(storage);
        lifetime.abort();
        lifetime = new AbortController();
        session = next;
    }
    process.on("message", message => {
        const data = message as { type: string; secret: string; session: string | null; id: string };
        if (data?.type !== "cloud-session") return;
        secret = data.secret;
        rotate(data.session);
        process.send?.({ type: "cloud-ready", id: data.id });
    });
    app.use(async (req, res, next) => {
        const path = req.path;
        if (/^\/api\/agent\//i.test(path) && (!secret || req.get("x-canvas-desktop") !== secret)) return void res.sendStatus(403);
        if (path.startsWith("/api/models/") || path === "/api/channels/models") {
            const groups = [req.body?.groupId, req.body?.call?.groupId, req.body?.request?.call?.groupId];
            if (groups.some(id => typeof id === "string" && id.startsWith(accountChannelPrefix)) && (!secret || req.get("x-canvas-desktop") !== secret)) return void res.sendStatus(403);
        }
        const showCredential = req.method === "POST" && path === "/api/agent/show-credential";
        const diagnostics = req.method === "GET" && path === "/api/desktop/feedback/diagnostics";
        if (!diagnostics && !showCredential && !(req.method === "GET" && getPaths.test(path) || req.method === "POST" && postPaths.test(path))) return next();
        if (!secret || req.get("x-canvas-desktop") !== secret || req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return void res.sendStatus(403);
        res.setHeader("Cache-Control", "no-store");
        if (diagnostics) {
            if (req.originalUrl !== path) return void res.sendStatus(400);
            const signal = requestSignal(res);
            try { res.json(await feedbackDiagnostics(storage.directory, signal)); }
            catch { if (!signal.aborted) res.status(500).json({ message: "诊断日志读取失败" }); }
            return;
        }
        const current = session;
        if (path === "/api/feedback") {
            const owner = desktopChannels.get(storage)?.userId;
            if (!current || !owner) return void res.status(401).json({ message: "请先登录" });
            if (req.get("x-canvas-account") !== encodeURIComponent(owner)) return void res.status(409).json({ message: "账号已变化，请重新确认反馈" });
        }
        if (path.startsWith("/api/sync/") || path.startsWith("/api/media/")) {
            const owner = desktopChannels.get(storage)?.userId;
            if (!owner || req.get("x-canvas-account") !== encodeURIComponent(owner)) return void res.status(409).json({ message: "账号已变化，请重新同步" });
        }
        const signal = AbortSignal.any([requestSignal(res), lifetime.signal]);
        function expire() {
            if (!current || current !== session) return;
            rotate(null);
            process.send?.({ type: "cloud-expired", session: current });
        }
        const headers = { Origin: site, ...(current && { Cookie: `__Host-canvas-session=${current}` }) };
        if (path === "/api/auth/logout") {
            expire();
            if (current) void fetch(site + path, { method: "POST", headers, redirect: "error" }).catch(() => undefined);
            return void res.json({ success: true });
        }
        if (!current && path === "/api/auth/session") return void res.json({ user: null });
        try {
            if (showCredential) {
                const account = desktopChannels.get(storage);
                const { field, group, userId } = req.body ?? {};
                if (!current || !account || account.userId !== userId) return void res.status(403).json({ message: "请重新登录后查看" });
                if (typeof group !== "string" || (field !== "baseUrl" && field !== "apiKey")) return void res.sendStatus(400);
                // 由云端实时核验超级管理员权限，不信任页面角色或缓存的个人资料。
                const permission = await fetch(`${site}/api/admin/system-channel`, { headers, signal, redirect: "error" });
                await permission.body?.cancel();
                if (permission.status === 401) expire();
                if (permission.status !== 200 || !permission.headers.get("content-type")?.includes("application/json")) {
                    return void res.status(403).json({ message: "无法确认超级管理员权限" });
                }
                const settings = await storage.read<{ group?: string }>("preferences", agentSettingsKey);
                if (group !== (settings?.value?.group ?? "cloud")) return void res.status(409).json({ message: "渠道已变化，请重新查看" });
                let value: string | undefined;
                if (group === "cloud") value = field === "apiKey" ? account.apiKey : account.baseUrl;
                else {
                    const saved = await findChannelGroup(storage, group).catch(() => null);
                    if (!saved) return void res.status(404).json({ message: "无法读取当前私人渠道" });
                    value = field === "apiKey" ? saved.group.apiKey : saved.channel.baseUrl;
                }
                signal.throwIfAborted();
                if (typeof value !== "string" || !value) return void res.status(404).json({ message: "此项尚未配置" });
                // 明文只交给 Electron 主进程的原生弹窗，不进入 HTTP 响应。
                process.send!({ type: "show-agent-credential", session: current, field, value });
                return void res.sendStatus(204);
            }
            if (path.endsWith("/upload")) {
                const id = path.split("/")[3];
                const target = uploads.get(id);
                const type = req.get("content-type"), length = req.get("content-length");
                if (!target || !type?.startsWith("multipart/form-data;") || !length) return void res.sendStatus(400);
                uploads.delete(id);
                // 只向官方接口签发的上传地址转发本次表单，不携带账号或本地服务凭据。
                const result = await fetch(target, {
                    method: "POST", redirect: "error", signal, duplex: "half", body: Readable.toWeb(req),
                    headers: { "Content-Type": type, "Content-Length": length },
                } as RequestInit);
                await result.body?.cancel();
                return void res.sendStatus(result.ok ? 204 : 502);
            }
            const url = new URL(site + path);
            if (path !== "/api/feedback") url.search = new URL(req.originalUrl, site).search;
            const response = await fetch(url, {
                method: req.method, headers: { ...headers, "Content-Type": "application/json" },
                body: req.method === "POST" ? JSON.stringify(req.body) : undefined, redirect: "error", signal,
            });
            if (response.ok && (path.startsWith("/api/library/media/") || path.endsWith("/content")) && response.body) {
                res.setHeader("Content-Type", response.headers.get("content-type") || "application/octet-stream");
                res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
                const length = response.headers.get("content-length");
                if (length) res.setHeader("Content-Length", length);
                await pipeline(Readable.fromWeb(response.body), res, { signal });
                return;
            }
            if (response.status === 401) {
                expire();
                return void res.status(401).json({ message: "登录已失效，请重新登录" });
            }
            if (path === "/api/feedback" && response.status === 413) {
                await response.body?.cancel();
                return void res.status(413).json({ message: "反馈附件过大，请减少截图后重试" });
            }
            const data = await response.json();
            signal.throwIfAborted();
            if (response.ok && path === "/api/auth/session" && !data.user) expire();
            if (response.ok && path === "/api/auth/session" && data.user) {
                const previous = desktopChannels.get(storage);
                if (!previous || previous.userId !== data.user.id || previous.authorizationId !== data.user.authorizationId) {
                    if (previous) rotate(current);
                    desktopChannels.set(storage, { userId: data.user.id, authorizationId: data.user.authorizationId, signal: lifetime.signal });
                }
            }
            if (response.ok && path === "/api/media/uploads" && !data.ready) {
                const target = new URL(data.upload.url);
                if (target.protocol !== "https:" || target.username || target.password || !/^[\w-]+$/.test(data.id)) return void res.sendStatus(502);
                uploads.set(data.id, target);
                data.upload.url = `http://127.0.0.1:${req.socket.localPort}/api/media/${data.id}/upload`;
            }
            if (response.ok && path.endsWith("/url")) data.url = path.replace(/\/url$/, "/content");
            const channel = desktopChannels.get(storage);
            if (path === "/api/auth/credentials") {
                if (!response.ok || !channel || typeof data.apiKey !== "string" || !data.apiKey || typeof data.baseUrl !== "string") {
                    return void res.status(response.ok ? 502 : response.status).json({ message: "账号渠道授权失败" });
                }
                channel.apiKey = data.apiKey;
                channel.baseUrl = data.baseUrl;
                return void res.json({ baseUrl: channel.baseUrl, hasApiKey: true });
            }
            if (channel && response.ok && path === "/api/system-channel") {
                channel.models = data.data.models.filter((model: { name: string }) => data.data.enabledModels.includes(model.name));
                channel.codexModels = data.data.codexModels;
                channel.defaultCodexModel = data.data.defaultCodexModel;
            }
            if (response.ok && path === "/api/auth/revoke-credentials") expire();
            res.status(response.status).json(data);
        } catch {
            if (!res.destroyed && !res.headersSent) res.status(503).json({ message: "暂时无法连接云服务，本机作品已保留" });
        }
    });
}
