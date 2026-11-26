import { create } from "zustand";
import { cloudRequest, CloudError } from "./api";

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
}>((set) => ({
    user: null, status: "loading", error: "",
    setUser: (user) => set((state) => ({ user: state.user?.id === user.id ? { ...state.user, ...user } : user, status: "authenticated", error: "" })),
    clearSession: () => set({ user: null, status: "guest", error: "" }),
}));
export const getAccount = () => useUserStore.getState().user?.id || "guest";

export async function initializeAccountSession() {
    try {
        const session = await cloudRequest<AccountSession>("/auth/session");
        if (session.user) useUserStore.getState().setUser(session.user);
        else useUserStore.getState().clearSession();
    } catch (error) {
        if (error instanceof CloudError && error.status === 401) useUserStore.getState().clearSession();
        else useUserStore.setState({ user: null, status: "offline", error: error instanceof Error ? error.message : "暂时无法连接账号服务" });
    }
}
export function loginAccount(returnTo = window.location.pathname + window.location.search) {
    const target = returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/account";
    window.location.assign(`/api/auth/login?returnTo=${encodeURIComponent(target)}`);
}
