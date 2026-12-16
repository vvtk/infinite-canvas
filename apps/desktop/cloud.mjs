import { app, ipcMain, safeStorage, shell } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";

const site = "https://canvas.llmroam.com";
const token = () => randomBytes(32).toString("base64url");
const valid = value => typeof value === "string" && /^[\w-]{43}$/.test(value);

async function authorize(signal) {
    const state = token();
    const verifier = token();
    const server = createServer();
    try {
        const code = await new Promise((resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            server.on("error", reject);
            server.listen(0, "127.0.0.1", () => {
                const { port } = server.address();
                server.on("request", (req, res) => {
                    const url = URL.parse(req.url, `http://127.0.0.1:${port}`);
                    if (req.method !== "GET" || req.headers.host !== `127.0.0.1:${port}` || url?.pathname !== "/desktop/callback" || url.searchParams.get("state") !== state) {
                        res.writeHead(404).end();
                        return;
                    }
                    const code = url.searchParams.get("code");
                    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", Connection: "close" });
                    res.end("请返回无限画布桌面版查看登录结果，可以关闭此页面。");
                    if (valid(code)) resolve(code);
                    else reject(new Error("授权未完成，请重新登录"));
                });
                const url = new URL("/api/auth/desktop/login", site);
                url.search = new URLSearchParams({ state, port: String(port), challenge: createHash("sha256").update(verifier).digest("base64url") });
                void shell.openExternal(url.href).catch(reject);
            });
        });
        const response = await fetch(`${site}/api/auth/desktop/exchange`, {
            method: "POST", headers: { Origin: site, "Content-Type": "application/json" },
            body: JSON.stringify({ code, verifier }), redirect: "error", signal,
        });
        if (!response.ok) throw new Error("授权兑换失败");
        const { session } = await response.json();
        if (!valid(session)) throw new Error("会话无效");
        return session;
    } finally {
        server.close();
        server.closeAllConnections();
    }
}

export async function connectDesktopCloud(window, host, origin) {
    const file = join(app.getPath("userData"), "cloud-session.bin");
    const secret = token();
    const contents = window.webContents;
    const secure = safeStorage.isEncryptionAvailable() && (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text");
    const saved = secure ? await readFile(file).then(bytes => safeStorage.decryptString(bytes)).catch(() => null) : null;
    let active;
    let pending;
    function install(session) {
        return new Promise((resolve, reject) => {
            const id = token();
            function ack(message) {
                if (message?.type !== "cloud-ready" || message.id !== id) return;
                cleanup();
                active = session;
                resolve();
            }
            function cleanup() { host.off("message", ack); host.off("disconnect", failed); }
            function failed() { cleanup(); reject(new Error("本地服务已关闭")); }
            host.on("message", ack);
            host.once("disconnect", failed);
            host.send({ type: "cloud-session", id, session, secret }, error => { if (error) failed(); });
        });
    }
    host.on("message", message => {
        if (message?.type !== "cloud-expired" || message.session !== active) return;
        active = null;
        void rm(file, { force: true }).catch(() => console.error("无法移除已失效的桌面会话"));
    });
    await install(valid(saved) ? saved : null);
    contents.session.webRequest.onBeforeSendHeaders({ urls: ["http://127.0.0.1/api/*"] }, (details, done) => {
        if (details.webContentsId === contents.id && new URL(details.url).origin === origin && URL.parse(contents.getURL())?.origin === origin) {
            details.requestHeaders["X-Canvas-Desktop"] = secret;
        }
        done({ requestHeaders: details.requestHeaders });
    });
    ipcMain.handle("canvas:login", async event => {
        if (event.senderFrame !== contents.mainFrame || new URL(contents.getURL()).origin !== origin) throw new Error("无效的登录来源");
        if (!secure) return "系统安全存储不可用，暂时无法登录。";
        pending?.abort();
        const attempt = pending = new AbortController();
        const signal = AbortSignal.any([attempt.signal, AbortSignal.timeout(15 * 60 * 1000)]);
        try {
            const session = await authorize(signal);
            signal.throwIfAborted();
            await writeFile(file, safeStorage.encryptString(session), { mode: 0o600 });
            await install(session);
            return "";
        } catch {
            return attempt.signal.aborted ? "已取消登录" : signal.aborted ? "登录已超时，请重新登录。" : "授权未完成，请重新登录。";
        } finally {
            if (pending === attempt && !window.isDestroyed()) {
                pending = undefined;
                if (window.isMinimized()) window.restore();
                window.focus();
            }
        }
    });
    window.once("closed", () => { pending?.abort(); ipcMain.removeHandler("canvas:login"); });
}
