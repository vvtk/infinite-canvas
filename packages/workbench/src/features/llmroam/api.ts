import { useUserStore } from "./session";
import { getSession, getSessionSignal } from "./session-context";
import type { AccountUsage, AccountUsagePeriod } from "../../../../../shared/account-usage";

export class CloudError extends Error {
    constructor(public status: number, message: string, public body?: unknown) { super(message); }
}
export async function cloudRequest<T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST", signal?: AbortSignal | null): Promise<T> {
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.split(/[?#]/)[0].split("/").some(part => part === "." || part === ".." || part.includes("%"))) throw new Error("无效的云服务路径");
    const { key, userId } = getSession();
    const requestSignal = signal === null ? undefined : signal ? AbortSignal.any([getSessionSignal(), signal]) : getSessionSignal();
    const response = await fetch(`/api${path}`, {
        method, signal: requestSignal, credentials: "same-origin", cache: "no-store",
        headers: {
            ...(body !== undefined && { "Content-Type": "application/json" }),
            ...(window.canvasDesktop && userId && { "X-Canvas-Account": encodeURIComponent(userId) }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    requestSignal?.throwIfAborted();
    if (response.status === 401 && key === getSession().key && path !== "/auth/logout") {
        const authenticated = getSession().userId !== null;
        useUserStore.getState().clearSession();
        if (authenticated) window.dispatchEvent(new Event("canvas-session-expired"));
    }
    if (!response.headers.get("content-type")?.includes("application/json")) throw new CloudError(response.status === 401 ? 401 : 503, "云服务尚未配置");
    const data = await response.json();
    if (!response.ok) throw new CloudError(response.status, data.message || "云请求失败，本地数据已保留", data);
    requestSignal?.throwIfAborted();
    return data as T;
}
export type AccountOverview = {
    user: { id: string; displayId: string; username: string; displayName: string; avatarUrl: string; points: number; role: number; isAdmin: boolean };
    storage: { usedBytes: number; quotaBytes: number };
    links: { rechargeUrl: string };
};
export const fetchAccountOverview = (signal?: AbortSignal, refresh = false) => cloudRequest<AccountOverview>(refresh ? "/account/overview?refresh=1" : "/account/overview", undefined, "GET", signal);
export const fetchAccountUsage = (period: AccountUsagePeriod, signal?: AbortSignal) => cloudRequest<AccountUsage>(`/account/usage?period=${period}`, undefined, "GET", signal);
