import { create } from "zustand";
import { cloudRequest, CloudError } from "./api";
import { getSession, rotateSession, updateSessionRole, restoreGuestRequests } from "./session-context";

export { getSession, subscribe } from "./session-context";

export type LocalUser = {
    id: string; displayId?: string; username: string; displayName: string; avatarUrl: string;
    role?: number; points?: number; usedPoints?: number; isAdmin?: boolean; authorizationId?: number;
};
export type AccountSession = { user: LocalUser | null };
export const useUserStore = create<{
    user: LocalUser | null;
    status: "loading" | "authenticated" | "guest" | "offline";
    error: string;
    setUser(user: LocalUser): void;
    clearSession(): void;
}>((set, get) => ({
    user: null, status: "loading", error: "",
    setUser(user) {
        const previous = get().user;
        const next = previous?.id === user.id ? { ...previous, ...user } : user;
        set({ user: next, status: "authenticated", error: "" });
        const admin = next.isAdmin === true || (next.role ?? 0) >= 10;
        if (previous?.id !== user.id || previous?.authorizationId !== next.authorizationId) rotateSession(user.id, admin);
        else updateSessionRole(admin);
    },
    clearSession() {
        set({ user: null, status: "guest", error: "" });
        if (getSession().userId !== null) rotateSession(null);
        else restoreGuestRequests();
    },
}));
export const getAccount = () => useUserStore.getState().user?.id || "guest";
let initializing: Promise<void> | undefined;
export function initializeAccountSession() {
    if (initializing) return initializing;
    const key = getSession().key;
    initializing = (async () => {
        try {
            const session = await cloudRequest<AccountSession>("/auth/session");
            if (getSession().key !== key) return;
            if (session.user) useUserStore.getState().setUser(session.user);
            else useUserStore.getState().clearSession();
        } catch (error) {
            if (getSession().key !== key || (error instanceof Error && error.name === "AbortError")) return;
            if (error instanceof CloudError && error.status === 401) useUserStore.getState().clearSession();
            else useUserStore.setState(state => ({
                status: state.user ? "authenticated" : state.status === "loading" ? "offline" : state.status,
                error: `${error instanceof Error ? error.message : "暂时无法连接账号服务"}，请重试连接。`,
            }));
        }
    })().finally(() => { initializing = undefined; });
    return initializing;
}
export function loginAccount(returnTo = window.location.pathname + window.location.search) {
    const target = returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/account";
    window.location.assign(`/api/auth/login?returnTo=${encodeURIComponent(target)}`);
}
