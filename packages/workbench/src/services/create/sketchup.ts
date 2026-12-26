import { create } from "zustand";
import type { SketchupModel, SketchupOrigin } from "@infinite-canvas/shared/sketchup";
import { assignProject, beginProjectRun } from "@workbench/stores/use-creative-project-store";
import { bindingFor } from "@workbench/stores/use-agent-engine";
import { LocalAgentError } from "../agent/local";
import { saveAgentThread, useThreads, type CreateAgentThread } from "./agent-logs";
import { nativeAction, nativeErrorStatus, nativeLease } from "./native-lease";
import { createSessionId } from "./logs";

export const useSketchupConnections = create<Record<string, string>>(() => ({}));
export const sketchupStatus = (id: string, status: string) => useSketchupConnections.setState({ [id]: status });
export const sketchupPrompts = [
    "搭建一间带落地窗的客厅，布置沙发、茶几和书架",
    "检查现有模型的主要尺寸，梳理群组和组件层级",
    "根据参考图搭建两层住宅的建筑白模，保留门窗洞口",
    "整理现有模型的标签，统一木饰面和墙面的材质",
    "设计一个开放式书柜，分隔出不同高度的层板",
    "为已有建筑模型添加屋顶、檐口和露台栏杆",
];
type Reply = { pending?: boolean; storageKey?: string; cancelled?: boolean; model?: SketchupModel; screenshot?: boolean; value?: unknown; bytes?: number; note?: string };
export async function sketchupLease(session: string, signal: AbortSignal, progress?: (text: string) => void) {
    if (!window.canvasDesktop?.sketchup) throw new LocalAgentError("请使用 Windows 或 macOS 桌面版连接 SketchUp");
    return nativeLease<Reply>("sketchup", session, signal, progress ?? (text => sketchupStatus(session, text)));
}

export async function createSketchupModel(blank: boolean, project: string | undefined, origin: SketchupOrigin | undefined, signal: AbortSignal, model?: string, progress?: (text: string) => void) {
    const id = createSessionId();
    const member = `session:${id}` as const;
    progress?.("排队中");
    let linked = false, saved = false;
    let release: (() => void) | undefined;
    try {
        if (project) { await assignProject(member, project); linked = true; }
        release = beginProjectRun(member);
        progress?.("准备模型中");
        const { model: sketchup } = await nativeAction(signal, status => sketchupLease(id, signal, status), "create",
            { source: blank ? "blank" : "pick", origin }, progress ?? (text => sketchupStatus(id, text)));
        if (!sketchup) return;
        const now = Date.now();
        const binding = bindingFor();
        const thread: CreateAgentThread = {
            id, title: sketchup.name, sketchup, createdAt: now, updatedAt: now, messages: [], items: [],
            binding: binding.engineId === "system" ? { engineId: "system" } : model ? { ...binding, model } : binding,
        };
        await saveAgentThread(thread);
        saved = true;
        useThreads.setState(s => ({ threads: [thread, ...s.threads.filter(t => t.id !== id)] }));
        sketchupStatus(id, "工作副本就绪");
        return id;
    } finally {
        release?.();
        if (linked && !saved) await assignProject(member);
    }
}

export async function sketchupAction(session: string, model: string, action: "resume" | "export" | "reveal", signal: AbortSignal) {
    try {
        const result = await nativeAction(signal, status => sketchupLease(session, signal, status), action, { model }, text => sketchupStatus(session, text));
        if (action === "resume") sketchupStatus(session, result.pending ? "部分操作未确认" : "工作副本就绪");
        return result;
    } catch (error) {
        if (action === "resume") sketchupStatus(session, nativeErrorStatus(error));
        throw error;
    }
}

export async function forkSketchupModel(session: string, model: string, targetSession: string, signal: AbortSignal) {
    const lease = await sketchupLease(session, signal);
    try {
        const result = await lease.request("fork", { model, targetSession });
        if (!result.model || result.model.id === model) throw Error("请先保存并核对原 SKP 工作副本。");
        return result.model;
    } finally { lease.close(); }
}
