import type { CloudDomain } from "./records";

type CanvasSessionHandle = { projectId: string; signal: AbortSignal; flush(): Promise<void>; close(): Promise<void> };
const sessions = new Set<CanvasSessionHandle>();
const applying = new Set<string>();
const keyOf = (domain: CloudDomain, id: string) => JSON.stringify([domain, id]);

export function registerCloudCanvasSession(session: CanvasSessionHandle) {
    sessions.add(session);
    return () => { sessions.delete(session); };
}

export async function flushCloudCanvasSessions() {
    await Promise.all([...sessions].filter((session) => !session.signal.aborted).map((session) => session.flush()));
}

export async function closeCloudCanvasSessions(id?: string) {
    await Promise.all([...sessions].filter((session) => id === undefined || session.projectId === id).map((session) => session.close()));
}

export function beginCloudRecordApply(domain: CloudDomain, id: string) {
    const key = keyOf(domain, id);
    if (applying.has(key)) throw new Error("该记录正在应用云端数据，请稍后重试");
    applying.add(key);
    return () => { applying.delete(key); };
}

export function isCloudRecordApplying(domain: CloudDomain, id?: string) {
    return id === undefined ? [...applying].some((key) => JSON.parse(key)[0] === domain) : applying.has(keyOf(domain, id));
}

export function assertCloudRecordEditable(domain: CloudDomain, id?: string) {
    if (isCloudRecordApplying(domain, id)) throw new Error("正在应用云端记录，请稍后重试编辑");
}
