export class CloudError extends Error {
    constructor(public status: number, message: string, public body?: unknown) { super(message); }
}

export async function cloudRequest<T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST", signal?: AbortSignal | null): Promise<T> {
    if (!path.startsWith("/") || path.startsWith("//")) throw new Error("无效的云服务路径");
    const response = await fetch(`/api${path}`, {
        method, signal, credentials: "same-origin", cache: "no-store",
        headers: body === undefined ? {} : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 401 && /^\/(auth\/(session|credentials|revoke-credentials)|account|admin|sync|media|system-channel|ai-events)(\/|\?|$)/.test(path)) {
        window.dispatchEvent(new Event("canvas-session-expired"));
    }
    if (!response.headers.get("content-type")?.includes("application/json")) throw new CloudError(503, "云服务尚未配置");
    const data = await response.json();
    if (!response.ok) throw new CloudError(response.status, data.message || "云请求失败，本地数据已保留", data);
    return data as T;
}

export type AccountOverview = {
    user: { id: string; displayId: string; username: string; displayName: string; avatarUrl: string; points: number; role: number; isAdmin: boolean };
    storage: { usedBytes: number; quotaBytes: number };
    links: { rechargeUrl: string };
};
export const fetchAccountOverview = () => cloudRequest<AccountOverview>("/account/overview");
