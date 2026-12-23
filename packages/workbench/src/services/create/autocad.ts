import type { AgentApproval } from "@infinite-canvas/shared/agent-runtime";
import { create } from "zustand";
import type { CadDrawing, CadOrigin } from "@infinite-canvas/shared/autocad";
import { assignProject, beginProjectRun } from "@workbench/stores/use-creative-project-store";
import { bindingFor } from "@workbench/stores/use-agent-engine";
import { nativeErrorStatus, nativeLease } from "./native-lease";
import { LocalAgentError } from "../agent/local";
import { saveAgentThread, useThreads, type CreateAgentThread } from "./agent-logs";
import { createSessionId } from "./logs";

export const useCadConnections = create<Record<string, string>>(() => ({}));
export const cadStatus = (id: string, status: string) => useCadConnections.setState({ [id]: status });
export const cadPrompts = [
    "绘制一套两室一厅的住宅平面图，标注主要尺寸",
    "检查现有图纸中的尺寸标注，标出需要复核的位置",
    "根据参考图绘制平面布局，用不同图层区分墙体和门窗",
    "整理现有图纸的图层，统一线型、线宽和颜色",
    "绘制一张实木书桌的三视图，标注板材厚度",
    "为已有平面图补充墙体尺寸、门窗编号和图例",
];

type Reply = { storageKey?: string; dxf?: { name: string; storageKey: string }; cancelled?: boolean; drawing?: CadDrawing; note?: string; value?: string; approval?: AgentApproval; bytes?: number };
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
        cadStatus(id, "已连接");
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
        if (action === "resume") cadStatus(session, "已连接");
        return result;
    } catch (error) {
        if (action === "resume") cadStatus(session, nativeErrorStatus(error));
        throw error;
    } finally { lease.close(); }
}
