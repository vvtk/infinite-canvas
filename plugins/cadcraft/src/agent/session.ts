import type { CanvasNodeContext, ScopeBinding } from "@infinite-canvas/plugin-sdk";
import type { CadAgentResult } from "./task";

export type CadSession = (prompt: string, signal: AbortSignal) => Promise<CadAgentResult>;
const active = new Map<string, CadSession>();
const waiting = new Map<string, { resolve(session: CadSession): void; reject(error: unknown): void }>();
let openPanel: ((nodeId: string, scope: ScopeBinding, signal: AbortSignal) => Promise<void>) | undefined;
const keyOf = (projectId: string | undefined, nodeId: string) => JSON.stringify([projectId, nodeId]);

export function registerCadPanel(open: NonNullable<typeof openPanel>) {
    openPanel = open;
    return () => { if (openPanel === open) openPanel = undefined; };
}

export function attachCadSession(ctx: CanvasNodeContext, session: CadSession) {
    const key = keyOf(ctx.scope.projectId, ctx.node.id);
    active.set(key, session);
    waiting.get(key)?.resolve(session);
    return () => { if (active.get(key) === session) active.delete(key); };
}

export function rejectPendingCadSession(projectId: string | undefined, nodeId: string, error: unknown) {
    waiting.get(keyOf(projectId, nodeId))?.reject(error);
}

export async function delegateCad(nodeId: string, prompt: string, scope: ScopeBinding, caller: AbortSignal) {
    const signal = AbortSignal.any([scope.signal, caller]);
    const key = keyOf(scope.projectId, nodeId);
    signal.throwIfAborted();
    const open = active.get(key);
    if (open) return open(prompt, signal);
    if (!openPanel) throw new Error("CADCraft 插件未就绪");
    if (waiting.has(key)) throw new Error("该 CAD 节点正在打开");
    const launch = openPanel;
    let abort: () => void;
    const session = await new Promise<CadSession>((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        waiting.set(key, { resolve, reject });
        void launch(nodeId, scope, signal).catch(reject);
    }).finally(() => {
        waiting.delete(key);
        signal.removeEventListener("abort", abort);
    });
    signal.throwIfAborted();
    return session(prompt, signal);
}
