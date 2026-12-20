import { useCallback, useEffect, useRef, useState } from "react";
import { nodeProgress, type CanvasNodePanelProps } from "@infinite-canvas/plugin-sdk";
import { canvasImportMedia } from "@infinite-canvas/plugin-sdk/builtin";
import { savingNodeStatus, useNodeAgentStatus } from "@infinite-canvas/plugin-sdk/ui/node-agent-status";
import { NodeAgentPanel, useInlineAgentRun, useNodeAgentDelegation } from "@infinite-canvas/plugin-sdk/ui/node-agent-panel";
import type { SavedView, ViewerAction } from "../session";
import { takeModelImport } from "./model-import";
import "../viewer/viewer.css";
import "../viewer/agent-layout.css";
import type { ViewerBridge } from "../agent/viewer-bridge";
import { useSketchupAgent } from "../agent/use-sketchup-agent";

export default function ViewerPanel({ ctx, onClose, inline }: CanvasNodePanelProps) {
    const current = useRef({ ctx, onClose });
    current.current = { ctx, onClose };
    const bridge = useRef<ViewerBridge | null>(null);
    const signal = ctx.scope.signal;
    const active = !inline || inline.active;
    const [Viewer, setViewer] = useState<typeof import("../viewer/viewer")["Viewer"]>();
    const [viewerReady, setViewerReady] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [busy, setBusy] = useState("");
    const onReadyChange = useCallback((ready: boolean, error = "") => {
        setViewerReady(ready);
        setLoadError(error);
    }, []);
    useEffect(() => {
        if (!active) return;
        let cancelled = false;
        void import("../viewer/viewer").then(({ Viewer }) => {
            if (!cancelled && !signal.aborted) setViewer(() => Viewer);
        }, error => {
            if (!cancelled && !signal.aborted) onReadyChange(false, error instanceof Error ? error.message : "无法加载 SketchUp 查看器");
        });
        return () => { cancelled = true; };
    }, [active, onReadyChange, signal]);
    const request = useCallback(async (action: ViewerAction, signal: AbortSignal) => {
        const { ctx: owner, onClose: close } = current.current;
        signal.throwIfAborted();
        switch (action.action) {
            case "load": {
                const metadata = owner.getNode(owner.node.id)?.metadata;
                const view = (metadata?.sketchupView as SavedView | undefined) ?? null;
                const key = metadata?.attachments?.find(item => item.slot === view?.slot)?.storageKey;
                const file = key ? await owner.media.read(key, undefined, signal).catch(() => null) : null;
                signal.throwIfAborted();
                return { view, file, importFile: takeModelImport(owner), hasThumbnail: metadata?.mediaKind === "image" && Boolean(metadata.storageKey) };
            }
            case "save":
                try {
                    const thumbnail = await owner.images.store(action.image, signal, { thumbnail: true });
                    URL.revokeObjectURL(thumbnail.url);
                    signal.throwIfAborted();
                    if (!thumbnail.storageKey) throw new Error("无法存储视角缩略图");
                    await owner.updateMetadata({
                        sketchupView: action.view,
                        mediaKind: "image",
                        storageKey: thumbnail.storageKey,
                        mimeType: thumbnail.mimeType,
                    }, {
                        signal, keys: [action.view.slot], files: action.file ? [{ key: action.view.slot, file: action.file }] : [],
                    });
                } catch (error) {
                    signal.throwIfAborted();
                    console.error("[sketchup-viewer] 保存节点失败", error);
                    throw error;
                }
                return;
            case "capture":
                try {
                    await owner.commands.execute(canvasImportMedia, {
                        sourceNodeId: owner.node.id,
                        files: [new File([action.image], action.name, { type: "image/png" })],
                    }, { scope: owner.scope, signal });
                } catch (error) {
                    console.error("[sketchup-viewer] 写入截图失败", error);
                    throw new Error("截图未保存，请检查画布后重试");
                }
                return;
            case "close":
                close();
        }
    }, []);
    const agent = useSketchupAgent(ctx, { bridge, ready: viewerReady, inline, uploadReferences: inline?.uploadReferences });
    const queue = useInlineAgentRun({ inline, threadId: agent.history.selected, ready: viewerReady && !busy, error: loadError, send: agent.sendDraft, signal: ctx.scope.signal });
    useNodeAgentDelegation(inline?.delegation, viewerReady && !busy && agent.history.ready,
        loadError || (!agent.history.ready ? agent.history.error : ""), agent.delegate);
    const loading = "正在加载 SketchUp 查看器…";
    const agentStatus = agent.status || (queue.pending ? loading : "");
    const nodeRun = agent.history.activity;
    const nodeActivity = nodeRun ?? queue.loading;
    const latest = agent.history.threads[0];
    const lastTurn = latest?.turns.at(-1);
    const continuing = Boolean(agent.task && !agent.task.done);
    const nodeTask = agent.nodeTask;
    const step = nodeTask && !nodeTask.paused && !nodeTask.done ? nodeTask.steps.find(step => nodeTask.running
        ? step.id === nodeTask.running : !Object.hasOwn(nodeTask.completed, step.id))?.title : undefined;
    const taskStatus = nodeTask && !nodeTask.done && nodeTask.reason ? `${nodeTask.retrySave ? "保存未完成，请重试保存" : nodeTask.paused ? "等待补充" : "任务暂停"} · ${nodeTask.reason}` : "";
    const taskError = agent.history.error || loadError || (nodeTask?.done && lastTurn?.error === "任务已停止。" ? "" : queue.failure || lastTurn?.error);
    const status = nodeRun?.queued ? "排队中" : nodeTask?.saving ? savingNodeStatus : nodeRun?.status;
    const idle = nodeTask?.retrySave ? taskStatus || taskError : taskError || taskStatus;
    const message = nodeRun ? nodeProgress(status ?? "", nodeRun.liveTurn?.parts, step) : queue.loading ? loading : idle;
    useNodeAgentStatus(ctx, message || "", Boolean(nodeActivity), !nodeActivity && Boolean(taskError || nodeTask?.retrySave), nodeActivity);
    const stop = () => { queue.stop(); agent.stop(); };
    const panelAgent = { ...agent, status: agentStatus, stop,
        resumeGoal: inline && !agentStatus && !agent.history.saving && agent.history.canSend && !agent.uploading && !agent.task?.retrySave
            ? () => queue.submit(agent.goalDraft(), inline.activate) : undefined,
    };
    return <>
        {inline?.target && <NodeAgentPanel ctx={ctx} inline={inline} agent={panelAgent} attachments={agent.references} remove={agent.removeReference}
            fileTypes={agent.fileTypes} running={Boolean(agentStatus)} canContinue={continuing}
            canSend={!busy && (agent.task?.retrySave ? viewerReady : Boolean(agent.selectedModel) && agent.history.canSend && !agent.history.saving)}
            retrySave={agent.task?.retrySave ? () => void agent.retrySave() : undefined}
            send={() => {
                const draft = agent.snapshotDraft();
                if (draft) queue.submit(draft, inline.activate);
            }} stop={stop} />}
        {active && (Viewer
            ? <Viewer ctx={ctx} request={request} scope={signal} agent={panelAgent} bridgeRef={bridge} onReadyChange={onReadyChange}
                initialized={viewerReady} onBusyChange={setBusy} inline={inline} />
            : <div className="grid h-full place-content-center gap-3 text-center">
                <p role={loadError ? "alert" : "status"}>{loadError || "正在加载 SketchUp 查看器…"}</p>
                {queue.pending && <button type="button" onClick={stop}>停止任务</button>}
                {inline && <button type="button" onClick={inline.minimize}>返回画布</button>}
                <button type="button" onClick={onClose}>结束编辑</button>
            </div>)}
    </>;
}
