import type { AgentApproval } from "@infinite-canvas/shared/agent-runtime";
import { create } from "zustand";
import type { CadDrawing, CadOrigin } from "@infinite-canvas/shared/autocad";
import { assignProject, beginProjectRun } from "@workbench/stores/use-creative-project-store";
import { bindingFor } from "@workbench/stores/use-agent-engine";
import { nativeLease } from "./native-lease";
import { LocalAgentError } from "../agent/local";
import { saveAgentThread, useThreads, type CreateAgentThread } from "./agent-logs";
import { createSessionId } from "./logs";

export const useCadConnections = create<Record<string, boolean>>(() => ({}));
export const cadConnected = (id: string, connected: boolean) => useCadConnections.setState({ [id]: connected });
export const cadPrompts = ["检查图纸尺寸，标出需要复核的位置", "整理当前图纸的图层和颜色", "根据参考图绘制平面布局", "补充主要墙体的尺寸标注"];

type Reply = { cancelled?: boolean; drawing?: CadDrawing; note?: string; value?: string; approval?: AgentApproval; bytes?: number };
export async function cadLease(session: string, signal: AbortSignal) {
    if (!window.canvasDesktop?.autocad) throw new LocalAgentError("请使用 Windows 或 macOS 桌面版连接 AutoCAD");
    return nativeLease<Reply>("autocad", session, signal);
}

export async function createDrawing(blank: boolean, project: string | undefined, origin: CadOrigin | undefined, signal: AbortSignal, model?: string) {
    const id = createSessionId();
    const member = `session:${id}` as const;
    const lease = await cadLease(id, signal);
    let linked = false, saved = false;
    let release: (() => void) | undefined;
    try {
        if (project) { await assignProject(member, project); linked = true; }
        release = beginProjectRun(member);
        const { drawing, note } = await lease.request("create", { blank, origin });
        if (!drawing) return;
        const now = Date.now();
        const binding = bindingFor();
        const thread: CreateAgentThread = {
            id, title: drawing.name, cad: drawing, createdAt: now, updatedAt: now, messages: [],
            binding: binding.engineId === "system" ? { engineId: "system" } : model ? { ...binding, model } : binding,
            items: note ? [{ id: crypto.randomUUID(), role: "notice", text: note, createdAt: now }] : [],
        };
        await saveAgentThread(thread);
        saved = true;
        useThreads.setState(s => ({ threads: [thread, ...s.threads.filter(t => t.id !== id)] }));
        cadConnected(id, true);
        return id;
    } finally {
        lease.close(); release?.();
        if (linked && !saved) await assignProject(member);
    }
}

export async function forkDrawing(session: string, drawing: string, targetSession: string, signal: AbortSignal) {
    const lease = await cadLease(session, signal);
    try {
        const result = await lease.request("fork", { drawing, targetSession });
        if (!result.drawing || result.drawing.id === drawing) throw Error("请先保存并核对原 DWG 工作副本。");
        return result.drawing;
    } finally { lease.close(); }
}

export async function drawingAction(session: string, drawing: string, action: "resume" | "export" | "reveal", signal: AbortSignal) {
    const lease = await cadLease(session, signal);
    try {
        const result = await lease.request(action, { drawing });
        if (action === "resume") cadConnected(session, true);
        return result;
    } catch (error) {
        if (action === "resume") cadConnected(session, false);
        throw error;
    } finally { lease.close(); }
}
