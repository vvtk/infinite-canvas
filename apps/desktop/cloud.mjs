import { app, dialog, ipcMain, safeStorage, shell } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { showWorkbench } from "./workbench.mjs";

const site = "https://canvas.llmroam.com";
const token = () => randomBytes(32).toString("base64url");
const valid = value => typeof value === "string" && /^[\w-]{43}$/.test(value);

function finishCallback(res, success) {
    const nonce = token();
    const message = success ? "已登录无限画布，可以关闭此标签页。" : "登录未完成，请返回无限画布重新登录。";
    res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", Connection: "close",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
    });
    res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="color-scheme" content="light dark">
        <title>无限画布 · 桌面登录</title><script nonce="${nonce}">
        history.replaceState(null, "", location.pathname);
        ${success ? "window.close();" : ""}
        </script><p>${message}</p></html>`);
}

async function authorize(signal, saveSession) {
    const state = token();
    const verifier = token();
    const server = createServer();
    let callback;
    let success = false;
    try {
        const code = await new Promise((resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            server.on("error", reject);
            server.listen(0, "127.0.0.1", () => {
                const { port } = server.address();
                server.on("request", (req, res) => {
                    const url = URL.parse(req.url, `http://127.0.0.1:${port}`);
                    if (callback || req.method !== "GET" || req.headers.host !== `127.0.0.1:${port}` || url?.pathname !== "/desktop/callback" || url.searchParams.get("state") !== state) {
                        res.writeHead(404).end();
                        return;
                    }
                    const code = url.searchParams.get("code");
                    callback = res;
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
        signal.throwIfAborted();
        await saveSession(session);
        success = true;
    } finally {
        server.close();
        if (callback && !callback.destroyed) {
            callback.once("close", () => server.closeAllConnections());
            finishCallback(callback, success);
        } else server.closeAllConnections();
    }
}

export async function connectDesktopCloud(window, host, origin, canInteract) {
    const file = join(app.getPath("userData"), "cloud-session.bin");
    const secret = token();
    const contents = window.webContents;
    // macOS 与 Chromium 共用异步加密器；没有本地会话时不为云登录访问钥匙串。
    const mac = process.platform === "darwin";
    const secure = () => safeStorage.isEncryptionAvailable() && (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text");
    const saved = await readFile(file).then(async bytes => {
        if (!bytes.length) return null;
        if (mac) return (await safeStorage.decryptStringAsync(bytes)).result;
        return secure() ? safeStorage.decryptString(bytes) : null;
    }).catch(() => null);
    let active;
    let dialogs = new AbortController();
    let pending;
    function install(session) {
        return new Promise((resolve, reject) => {
            const id = token();
            function ack(message) {
                if (message?.type !== "cloud-ready" || message.id !== id) return;
                cleanup();
                dialogs.abort();
                dialogs = new AbortController();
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
        if (message?.type === "show-agent-credential") {
            if (!canInteract() || !active || message.session !== active || window.isDestroyed() || URL.parse(contents.getURL())?.origin !== origin) return;
            void dialog.showMessageBox(window, {
                title: "Codex 配置", message: message.field === "apiKey" ? "API Key" : "API 地址",
                detail: message.value, signal: dialogs.signal, buttons: ["关闭"], cancelId: 0,
            }).catch(() => dialog.showErrorBox("无法显示渠道信息", "请重新打开 Codex 配置后再试。"));
            return;
        }
        if (message?.type !== "cloud-expired" || message.session !== active) return;
        dialogs.abort();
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
        if (!canInteract() || event.senderFrame !== contents.mainFrame || new URL(contents.getURL()).origin !== origin) throw new Error("无效的登录来源");
        pending?.abort();
        const attempt = pending = new AbortController();
        const signal = AbortSignal.any([attempt.signal, AbortSignal.timeout(15 * 60 * 1000)]);
        let authorized = false;
        try {
            const available = mac ? await safeStorage.isAsyncEncryptionAvailable().catch(() => false) : secure();
            signal.throwIfAborted();
            if (!available) return "系统安全存储不可用，暂时无法登录。";
            await authorize(signal, async session => {
                const encrypted = mac ? await safeStorage.encryptStringAsync(session) : safeStorage.encryptString(session);
                signal.throwIfAborted();
                await writeFile(file, encrypted, { mode: 0o600 });
                await install(session);
                signal.throwIfAborted();
            });
            authorized = true;
            return "";
        } catch {
            return attempt.signal.aborted ? "已取消登录" : signal.aborted ? "登录已超时，请重新登录。" : "授权未完成，请重新登录。";
        } finally {
            if (pending === attempt && !window.isDestroyed()) {
                pending = undefined;
                showWorkbench(window, authorized);
            }
        }
    });
    window.once("closed", () => { dialogs.abort(); pending?.abort(); ipcMain.removeHandler("canvas:login"); });
}
