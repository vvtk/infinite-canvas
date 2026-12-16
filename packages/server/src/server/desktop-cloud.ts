import type { Express } from "express";
import type { FsStorage } from "../storage/fs-storage.js";
import { requestSignal } from "./request-signal.js";

const site = "https://canvas.llmroam.com";
const getPaths = /^\/api\/(?:auth\/session|account\/(?:overview|usage))$/;
const postPaths = /^\/api\/auth\/logout$/;

/** Only the Electron workbench receives the per-launch header. Never forward local request headers. */
export function mountDesktopCloud(app: Express, storage: FsStorage) {
    let secret: string | undefined;
    let session: string | null = null;
    let lifetime = new AbortController();
    function rotate(next: string | null) {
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
            const data = await response.json();
            signal.throwIfAborted();
            if (response.status === 401 || response.ok && path === "/api/auth/session" && !data.user) expire();
            res.status(response.status).json(data);
        } catch {
            if (!res.destroyed) res.status(503).json({ message: "暂时无法连接云服务，本机作品已保留" });
        }
    });
}
