import { documentMime, type AgentDocument } from "@infinite-canvas/shared/agent-document";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import type { AgentQueueControls } from "@infinite-canvas/plugin-sdk";
import { nativeFileMode, type NativeFileSession, type AgentQueueSelection, type AgentQueueTarget, type AgentSessionBinding } from "@infinite-canvas/shared/agent-runtime";
import { QueueBlocked, messageQueue, useAgentQueues, type Queued, type QueueSender } from "@workbench/stores/use-agent-queue";
import { agentRun, useAgentRuns } from "@workbench/stores/use-agent-runs";
import { getModelConfigIssue, getTextAgentSettings, useConfigStore } from "@workbench/stores/use-config-store";
import { ownerOf } from "@workbench/stores/use-creative-project-store";
import { nativeModelsFor, useAgentEngine } from "@workbench/stores/use-agent-engine";
import { generationDefaults } from "@workbench/features/llmroam/system-channel";
import { imageToDataUrl, readImageBlob } from "@workbench/services/image-storage";

export function queueChoice(binding: AgentSessionBinding, model: string, mode?: "plan" | "goal"): AgentQueueSelection {
    if (binding.engineId === "codex") return { engine: "codex", groupId: binding.groupId, model: binding.model, effort: binding.effort, mode: mode ?? "chat" };
    const config = generationDefaults(useConfigStore.getState().config, model, "text");
    return { engine: "system", textModel: model, settings: getTextAgentSettings(config, model) };
}
export function verifyQueue(item: Queued, binding: AgentSessionBinding, thread?: NativeFileSession) {
    const { target, selection } = item;
    const member: Parameters<typeof ownerOf>[0] = target.canvasId ? `canvas:${target.canvasId}` : `session:${target.sessionId}`;
    // 首次选文件前入队的消息跟随同一会话首次绑定的副本；已有副本仍严格核对 ID。
    const fileChanged = target.pendingFile ? target.pendingFile !== nativeFileMode(thread) : target.drawingId !== (thread?.sketchup ?? thread?.cad)?.id;
    if (target.projectId !== ownerOf(member)?.id || fileChanged) throw Error("原项目或工作副本已改变，请核对后继续。");
    if (binding.engineId !== selection.engine) throw Error("会话引擎已改变，请重新选择。");
    if (binding.engineId === "codex" && selection.engine === "codex") {
        const goal = binding.interaction;
        if (goal?.mode === "goal" && goal.goal && goal.status !== "complete") throw new QueueBlocked("请先继续或结束当前目标。");
        if (binding.groupId !== selection.groupId || !nativeModelsFor(useAgentEngine.getState(), binding).includes(selection.model)) throw Error("原 Codex 模型不可用，请重新选择。");
    } else if (selection.engine === "system" && getModelConfigIssue(generationDefaults(useConfigStore.getState().config, selection.textModel, "text"), selection.textModel)) {
        throw Error("排队消息原先选择的模型不可用，请重新选择。");
    }
}
export function useMessageQueue(key: string, target: AgentQueueTarget, selection: AgentQueueSelection, sender: QueueSender,
    compose: { steerText?(draft: Queued["draft"]): string; recorded?(id: string): boolean; snapshot?(): Queued["draft"] | Promise<Queued["draft"]> | null; draft: Queued["draft"]; restore(draft: Queued["draft"]): void; clear(): void; disabled?: boolean }) {
    const queue = messageQueue(key);
    const state = useAgentQueues(s => s[key]) ?? queue.state;
    const live = useAgentRuns(s => s.live[key]);
    const status = useAgentRuns(s => s.statuses[key]);
    const running = useAgentRuns(s => !!s.runs[key]);
    const suspended = useAgentRuns(s => s.snapshots[key]?.value.retry === "retrying" || s.snapshots[key]?.value.compaction?.status === "running");
    const editing = state.items.find(m => m.id === state.editing);
    const selected = (editing ? state.editChoice ?? editing.selection : state.choice) ?? selection;
    const next: AgentQueueControls["next"] = running || state.items.length ? {
        model: selected.engine === "system" ? selected.textModel : selected.model,
        effort: selected.engine === "system" ? selected.settings?.reasoningEffort : selected.effort as import("@infinite-canvas/shared/model-execution").ReasoningEffort,
        models: selected.engine === "codex" ? nativeModelsFor(useAgentEngine.getState(), { ...selected, engineId: "codex" }) : undefined,
        mode: selected.engine === "codex" ? selected.mode : undefined,
        choose(change) {
            if (selected.engine === "codex") queue.choose({ ...selected, ...change });
            else if (change.model) queue.choose(queueChoice({ engineId: "system" }, change.model));
            else if (change.effort) queue.choose({ ...selected, settings: { ...selected.settings, reasoningEffort: change.effort } });
        },
    } : undefined;
    const previous = useRef<{ key: string; draft: Queued["draft"] } | undefined>(undefined);
    const busy = useRef(false);
    const head = state.items[0];
    const confirmed = head?.state === "unconfirmed" && !running && compose.recorded?.(head.id) ? head.id : undefined;
    useEffect(() => {
        void queue.load(confirmed ? id => id === confirmed : undefined).catch(() => toast.error("消息队列读取失败。"));
    }, [queue, confirmed]);
    useEffect(() => () => {
        if (previous.current?.key === key && messageQueue(key) === queue && queue.state.editing) {
            queue.pause();
            queue.edit();
        }
    }, [queue, key]);
    const report = (e: unknown) => toast.error(e instanceof Error ? e.message : "消息未能保存，草稿已保留。");
    const cancel = () => {
        if (previous.current?.key === key) compose.restore(previous.current.draft);
        previous.current = undefined;
        queue.edit();
    };
    async function submit(steer = false) {
        if (busy.current || compose.disabled || queue.state.editing !== state.editing) return;
        busy.current = true;
        try {
            const draft = compose.snapshot ? await compose.snapshot() : compose.draft;
            if (queue.state.editing !== state.editing) return;
            if (!draft) throw Error("请核对输入和附件是否可用。");
            const files = draft.attachments as import("@infinite-canvas/plugin-sdk").AgentAttachment[] | undefined;
            const references = draft.references as import("@workbench/types/image").ReferenceImage[] | undefined;
            const images = (draft.images ?? references?.filter(ref => !ref.document) ?? files?.filter(f => f.mimeType.startsWith("image/")).map(f => ({ storageKey: f.modelStorageKey ?? f.storageKey })) ?? []) as { storageKey?: string }[];
            if (!draft.text.trim() && !images.length && !references?.some(ref => ref.document) && !files?.length && !(draft.documents as unknown[])?.length) return;
            if (images.some(i => !i.storageKey)) throw Error("请等待附件保存完成或重新添加图片。");
            if (steer) {
                const documents = draft.documents as AgentDocument[] | undefined ?? references?.flatMap(ref => ref.document ?? [])
                    ?? files?.flatMap(file => file.storageKey && documentMime(file.name) ? [{ ...file, storageKey: file.storageKey }] : []);
                const text = compose.steerText?.(draft) ?? draft.text;
                if (!live?.steer) throw Error("当前轮次已结束，请改为排队发送。");
                const urls = await Promise.all(images.map(i => imageToDataUrl(i)));
                await live.steer(text || (documents?.length ? "请查看补充文档。" : ""), urls, draft.text, documents);
            } else if (state.editing) {
                await queue.replace(state.editing, draft, selected);
                cancel();
                return;
            } else {
                await queue.add(target, selected, draft, sender);
                const run = agentRun(key);
                if (run && live?.nextMode) { run.applyNextMode = undefined; run.update({ nextMode: undefined }); }
            }
            compose.clear();
        } catch (e) { report(e); } finally { busy.current = false; }
    }
    const controls: AgentQueueControls = {
        ...state, next, supplements: live?.supplements, expand: queue.expand, submit: () => void submit(),
        steer: live?.steer && !suspended && status === "运行中" && !live.steering && !live.uncertain && !live.nextMode && next?.mode === "chat" && !live.pendingPlan && !live.pendingQuestions?.length ? () => void submit(true) : undefined,
        toggle() { try { state.paused ? queue.resume(sender) : queue.pause(); } catch (e) { report(e); } },
        edit(id) {
            if (!id) return cancel();
            const item = state.items.find(m => m.id === id);
            if (!item || busy.current) return;
            queue.edit(id);
            if (queue.state.editing !== id) return;
            previous.current = { key, draft: compose.draft };
            compose.restore(item.draft);
        },
        remove(id) { void queue.replace(id).catch(report); },
    };
    return controls;
}
export async function checkImages(images: { storageKey?: string }[]) {
    await Promise.all(images.map(image => readImageBlob(image.storageKey, undefined).catch(() => { throw Error("部分引用已失效，请编辑后继续。"); })));
}
