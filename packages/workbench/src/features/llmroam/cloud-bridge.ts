import { cloudRequest } from "./api";
import { initializeAccountSession, useUserStore } from "./session";
import { getSession, subscribe } from "./session-context";
import { clearAccountCredential } from "./credentials";
import { initializeSystemChannel, observeSystemPreferences } from "./system-channel";
export { initializeAccountSession } from "./session";
export const accountCloudAdapter = { request: cloudRequest, getSession, subscribe };

let stop: (() => void) | undefined;
/** Entry calls after channel adapter initialization and loadChannelConfig(). */
export async function bootstrapAccount() {
    if (stop) return cleanupAccount;
    let previous = "";
    let work = Promise.resolve();
    const reconcile = () => {
        const session = getSession();
        if (session.key === previous) return;
        previous = session.key;
        work = work.catch(() => undefined).then(async () => {
            await clearAccountCredential();
            if (getSession().key !== session.key || !session.userId) return;
            try { await initializeSystemChannel(); }
            catch (error) {
                if (getSession().key === session.key) useUserStore.setState({ error: error instanceof Error ? error.message : "账号渠道加载失败" });
            }
        });
    };
    const unsubscribe = subscribe(reconcile);
    const stopPreferences = observeSystemPreferences();
    stop = () => { unsubscribe(); stopPreferences(); stop = undefined; };
    await clearAccountCredential();
    // Namespace startup may already have resolved the cookie session.
    if (useUserStore.getState().status === "loading") await initializeAccountSession();
    reconcile();
    await work;
    return cleanupAccount;
}
export async function cleanupAccount() {
    stop?.();
    useUserStore.getState().clearSession();
    await clearAccountCredential();
}
let signingOut: Promise<void> | undefined;
export function logoutAccount() {
    if (signingOut) return signingOut;
    useUserStore.getState().clearSession();
    signingOut = (async () => {
        const results = await Promise.allSettled([
            clearAccountCredential(),
            cloudRequest("/auth/logout", {}, "POST", null),
        ]);
        const failed = results.find(result => result.status === "rejected");
        if (failed?.status === "rejected") throw failed.reason;
    })().finally(() => { signingOut = undefined; });
    return signingOut;
}
