import { create } from "zustand";
import type { SketchupModel, SketchupOrigin } from "@infinite-canvas/shared/sketchup";
import { assignProject, beginProjectRun } from "@workbench/stores/use-creative-project-store";
import { bindingFor } from "@workbench/stores/use-agent-engine";
import { LocalAgentError } from "../agent/local";
import { saveAgentThread, useThreads, type CreateAgentThread } from "./agent-logs";
import { nativeLease } from "./native-lease";
import { createSessionId } from "./logs";

export const useSketchupConnections = create<Record<string, string>>(() => ({}));
export const sketchupStatus = (id: string, status: string) => useSketchupConnections.setState({ [id]: status });
export const sketchupPrompts = ["检查模型尺寸和组件层级", "根据参考图搭建白模", "创建带门窗的房间", "整理标签和材质"];
type Reply = { cancelled?: boolean; model?: SketchupModel; screenshot?: boolean; value?: unknown; bytes?: number; note?: string };
export async function sketchupLease(session: string, signal: AbortSignal, progress?: (text: string) => void) {
    if (!window.canvasDesktop?.sketchup) throw new LocalAgentError("请使用 Windows 或 macOS 桌面版连接 SketchUp");
    return nativeLease<Reply>("sketchup", session, signal, progress ?? (text => sketchupStatus(session, text)));
}

export async function createSketchupModel(blank: boolean, project: string | undefined, origin: SketchupOrigin | undefined, signal: AbortSignal, model?: string, progress?: (text: string) => void) {
    const id = createSessionId();
    const member = `session:${id}` as const;
    progress?.("排队中");
    const lease = await sketchupLease(id, signal, progress);
    let linked = false, saved = false;
    let release: (() => void) | undefined;
    try {
        if (project) { await assignProject(member, project); linked = true; }
        release = beginProjectRun(member);
        progress?.("准备模型中");
        const { model: sketchup } = await lease.request("create", { blank, origin });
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
        sketchupStatus(id, "已连接");
        return id;
    } finally {
        lease.close(); release?.();
        if (linked && !saved) await assignProject(member);
    }
}

export async function sketchupAction(session: string, model: string, action: "resume" | "export" | "reveal", signal: AbortSignal) {
    const lease = await sketchupLease(session, signal);
    try {
        const result = await lease.request(action, { model });
        if (action === "resume") sketchupStatus(session, "已连接");
        return result;
    } catch (error) {
        if (action === "resume") sketchupStatus(session, error instanceof Error && error.message.includes("待核实") ? "待核实" : "连接异常");
        throw error;
    } finally { lease.close(); }
}

export async function forkSketchupModel(session: string, model: string, targetSession: string, signal: AbortSignal) {
    const lease = await sketchupLease(session, signal);
    try {
        const result = await lease.request("fork", { model, targetSession });
        if (!result.model || result.model.id === model) throw Error("请先保存并核对原 SKP 工作副本。");
        return result.model;
    } finally { lease.close(); }
}
