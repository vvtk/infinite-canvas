import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Express } from "express";
import type { FsStorage } from "../storage/fs-storage.js";
import { desktopChannels } from "../models/channels.js";
import { accountChannelPrefix } from "@infinite-canvas/shared/models";
import { requestSignal } from "./request-signal.js";

const site = "https://canvas.llmroam.com";
const getPaths = /^\/api\/(?:auth\/session|account\/(?:overview|usage)|system-channel|library\/(?:settings|prompt-sources|media\/[\w-]+|(?:prompts|tutorials|assets|skills)(?:\/[\w-]+)?))$/;
const postPaths = /^\/api\/(?:auth\/(?:logout|credentials|revoke-credentials)|ai-events)$/;

/** Only the Electron workbench receives the per-launch header. Never forward local request headers. */
export function mountDesktopCloud(app: Express, storage: FsStorage) {
    let secret: string | undefined;
    let session: string | null = null;
    let lifetime = new AbortController();
    function rotate(next: string | null) {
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
        const groupId = req.body?.groupId ?? req.body?.call?.groupId ?? req.body?.request?.call?.groupId;
        if (path.startsWith("/api/models/") && typeof groupId === "string" && groupId.startsWith(accountChannelPrefix) && (!secret || req.get("x-canvas-desktop") !== secret)) return void res.sendStatus(403);
        if (!(req.method === "GET" && getPaths.test(path) || req.method === "POST" && postPaths.test(path))) return next();
        if (!secret || req.get("x-canvas-desktop") !== secret || req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return void res.sendStatus(403);
        const current = session;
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
            const url = new URL(site + path);
            url.search = new URL(req.originalUrl, site).search;
            const response = await fetch(url, {
                method: req.method, headers: { ...headers, "Content-Type": "application/json" },
                body: req.method === "POST" ? JSON.stringify(req.body) : undefined, redirect: "error", signal,
            });
            if (response.ok && path.startsWith("/api/library/media/") && response.body) {
                res.setHeader("Content-Type", response.headers.get("content-type") || "application/octet-stream");
                res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
                const length = response.headers.get("content-length");
                if (length) res.setHeader("Content-Length", length);
                await pipeline(Readable.fromWeb(response.body), res, { signal });
                return;
            }
            const data = await response.json();
            signal.throwIfAborted();
            if (response.status === 401 || response.ok && path === "/api/auth/session" && !data.user) expire();
            if (response.ok && path === "/api/auth/session" && data.user) {
                const previous = desktopChannels.get(storage);
                if (previous?.userId !== data.user.id) desktopChannels.set(storage, { userId: data.user.id, signal: lifetime.signal });
            }
            const channel = desktopChannels.get(storage);
            if (path === "/api/auth/credentials") {
                if (!response.ok || !channel || typeof data.apiKey !== "string" || !data.apiKey || typeof data.baseUrl !== "string") {
                    return void res.status(response.ok ? 502 : response.status).json({ message: "账号渠道授权失败" });
                }
                channel.apiKey = data.apiKey;
                channel.baseUrl = data.baseUrl;
                return void res.json({ baseUrl: channel.baseUrl, hasApiKey: true });
            }
            if (channel && response.ok && path === "/api/system-channel") channel.models = data.data.models.filter((model: { name: string }) => data.data.enabledModels.includes(model.name));
            if (response.ok && path === "/api/auth/revoke-credentials") expire();
            res.status(response.status).json(data);
        } catch {
            if (!res.destroyed && !res.headersSent) res.status(503).json({ message: "暂时无法连接云服务，本机作品已保留" });
        }
    });
}
