export type CloudSession = { key: string; userId: string | null; admin: boolean };
let epoch = 0;
let controller = new AbortController();
let session: CloudSession = { key: `guest:${epoch}`, userId: null, admin: false };
const listeners = new Set<() => void>();
export const getSession = () => session;
export const getSessionSignal = () => controller.signal;
/** Quiesce requests without publishing guest before the logout cookie is cleared. */
export function cancelSessionRequests() {
    controller.abort();
}
export function restoreGuestRequests() {
    if (session.userId === null && controller.signal.aborted) controller = new AbortController();
}
export function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
export function rotateSession(userId: string | null, admin = false) {
    controller.abort();
    controller = new AbortController();
    session = { key: `${userId ?? "guest"}:${++epoch}`, userId, admin };
    listeners.forEach(listener => listener());
}
export function updateSessionRole(admin: boolean) {
    if (session.admin === admin) return;
    session = { ...session, admin };
    listeners.forEach(listener => listener());
}
