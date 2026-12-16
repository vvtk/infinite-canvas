import { cloudRequest } from "./api";
import { initializeAccountSession, useUserStore } from "./session";
import { getSession, subscribe, cancelSessionRequests } from "./session-context";
import { accountChannelPrefix, clearAccountCredential } from "./credentials";
import { initializeSystemChannel, observeSystemPreferences, refreshSystemChannel, flushSystemPreferences } from "./system-channel";
import { useConfigStore } from "@workbench/stores/use-config-store";
export { initializeAccountSession } from "./session";

export async function refreshDesktopAccount() {
    const { key, userId } = getSession();
    await initializeAccountSession();
    if (!userId || key !== getSession().key || useUserStore.getState().error) return;
    try {
        const configured = useConfigStore.getState().config.channels.some(channel => channel.id === accountChannelPrefix + userId);
        if (configured) await refreshSystemChannel();
        else await initializeSystemChannel();
    } catch (error) {
        if (key === getSession().key) useUserStore.setState({ error: error instanceof Error ? error.message : "账号渠道加载失败" });
    }
}
export const accountCloudAdapter = { request: cloudRequest, getSession, subscribe, systemChannelChanged };
/** Admin mutations call this after the API write succeeds. */
export function systemChannelChanged() {
    return refreshSystemChannel(true);
}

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
    const key = getSession().key;
    cancelSessionRequests();
    useUserStore.setState({ error: "" });
    signingOut = (async () => {
        const results = await Promise.allSettled([
            clearAccountCredential(),
            flushSystemPreferences(),
            cloudRequest("/auth/logout", {}, "POST", null),
        ]);
        const failed = results.find(result => result.status === "rejected");
        if (failed?.status === "rejected") throw failed.reason;
        // Publishing guest can trigger main's immediate reload. Cookie and local saves must be settled first.
        if (getSession().key === key) useUserStore.getState().clearSession();
    })().catch(error => {
        if (getSession().key === key) useUserStore.setState({ error: "退出未完成，请重试退出。" });
        // Keep the old signal aborted so stale account work cannot refill UI while retrying.
        throw error;
    }).finally(() => { signingOut = undefined; });
    return signingOut;
}
