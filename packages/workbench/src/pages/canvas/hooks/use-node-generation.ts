import { beginProjectRun } from "@workbench/stores/use-creative-project-store";
import { placeGeneratedNode, readGenerationPlacement } from "@workbench/lib/canvas/canvas-generation-placement";
import { uploadCanvasReferences } from "@workbench/lib/canvas/manual-references";
import { computeMediaSize, inferMediaScale } from "@workbench/lib/media-size";
import { commitHostTransaction } from "@workbench/lib/canvas/host-transaction";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction, type RefObject } from "react";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { nanoid } from "nanoid";
import type { CommandContext, PluginCommand } from "@infinite-canvas/plugin-sdk";
import { bindHostActions } from "@workbench/lib/canvas/host-actions";
import { commands, nodeGenerate, nodeRetry, nodeStop, nodeOpenPanel, nodeSetTextContent } from "@infinite-canvas/plugin-sdk/builtin";
import { PluginError, getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { CanvasNodeType, isCanvasTaskBinding, isWebVideoTaskOwner, type CanvasImageGenerationSnapshot, type CanvasNodeData, type CanvasNodeMetadata, type CanvasNodeText, type CanvasWebVideoTask } from "@infinite-canvas/shared/canvas/schema/canvas";
import { NODE_DEFAULT_SIZE } from "@infinite-canvas/shared/canvas/schema/node-specs";
import type { CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import { clearWebImageWrite, pendingWebImageWrite, reserveWebImageWrite } from "@workbench/lib/canvas/web-image-writes";
import { prepareImage } from "@workbench/lib/canvas/canvas-session-media";
import { prepareCanvasImageResults } from "@workbench/lib/canvas/canvas-image-results";
import { builtinPlugin } from "@workbench/lib/plugins/registry";
import { emitPluginEvent } from "@workbench/lib/plugins/runtime";
import { getNodeDefinition, getNodeSpec, readNodeResource } from "@workbench/lib/canvas/node-registry";
import { failImageResult, hasSavedImageResult, imageResultSlots, mergeImageResults, writeMediaResult } from "@workbench/lib/canvas/node-media-results";
import { archiveImagePack, registerCanvasNodeAsset } from "@workbench/lib/canvas/register-canvas-asset";
import { layerSplitPrompt } from "@workbench/lib/canvas/image-pack";
import { useCanvasTasks } from "../use-canvas-tasks";
import { models } from "@workbench/services/api/models/runtime";
import { requestEdit, requestGeneration, requestImageQuestion } from "@workbench/services/api/image";
import { requestAudioGeneration } from "@workbench/services/api/audio";
import { createVideoGenerationTask, isVideoTaskFailed, resolveGeneratedVideo, videoChannelFingerprint, waitForVideoGenerationTask } from "@workbench/services/api/video";
import type { UploadedFile } from "@workbench/services/file-storage";
import { useConfigStore, useEffectiveConfig, type AiConfig } from "@workbench/stores/use-config-store";
import { useAssetStore } from "@workbench/stores/use-asset-store";
import { getDataUrlByteSize } from "@workbench/lib/image-utils";
import { fitNodeSize, resizeMediaFrame } from "@workbench/lib/canvas/canvas-node-size";
import { audioMetadata, buildAudioGenerationMetadata, buildImageGenerationMetadata, createCanvasNode, imageMetadata, videoMetadata } from "@workbench/lib/canvas/canvas-node-factory";
import { buildGenerationConfig, getConfigImageOutput, generationReferences, getGenerationCount, getNodeRegenerateBehavior, hasResumableVideoTask, isGenerationCanceled, replaceTextGroup, resetWebVideoSubmission, resolveMetadataReferences, sourceNodeReferenceImages } from "@workbench/lib/canvas/canvas-generation-helpers";
import { buildNodeGenerationContext, buildNodeResponseMessages } from "@workbench/components/canvas/canvas-node-generation";
import type { CanvasNodeGenerationMode } from "@workbench/components/canvas/canvas-node-prompt-panel";
import type { ReferenceVideo, ReferenceAudio } from "@workbench/types/media";
import { resolveNodeRetryTarget, setTextNodeContent, startNodeGenerationRequest, stopNodeGenerationRequests, type CanvasGenerationRequest } from "@workbench/lib/canvas/node-generation-state";
import { confirmNodeStop, type NodeStopConfirmation } from "@workbench/lib/canvas/confirm-node-stop";
import { readWebVideoTaskResult, sameWebVideoTask, saveWebVideoTask } from "./web-video-task";
import { createImageEditCommands, type ApplyCanvasImageResult, type ApplyCanvasImageResults } from "./image-edit-generation";
import { cancelUpscale, hasUpscaleJob, retryUpscale } from "@workbench/stores/canvas/use-upscale-job-store";
import { cancelVideoTrimJob, retryVideoTrimJob, useVideoTrimJobStore } from "@workbench/stores/canvas/use-video-trim-job-store";
import type { OpenNodePanel } from "./use-plugin-host";

const VIDEO_NODE_MAX_WIDTH = 420;
const VIDEO_NODE_MAX_HEIGHT = 420;
const NODE_STATUS_IDLE = "idle" as const;
const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const NODE_STATUS_ERROR = "error" as const;

function generationErrorMessage(error: unknown) {
    console.error("[canvas] node generation", error);
    return error instanceof ModelExecutionError ? error.message : getPluginErrorMessage(error);
}

function applyGeneratedVideo(item: CanvasNodeData, video: UploadedFile, extra: CanvasNodeData["metadata"] = {}): CanvasNodeData {
    const videoSize = fitNodeSize(video.width || item.width, video.height || item.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
    return {
        ...item,
        ...(!item.metadata?.mediaRegenerate ? resizeMediaFrame(item, videoSize) : {}),
        metadata: writeMediaResult(item.metadata, { ...videoMetadata(video), webVideoSubmissionId: undefined, webVideoTask: undefined, ...extra }),
    };
}

// 一个工作区只注册一次命令；每次执行按原画布选择处理器。
const generators = new Map<string, PluginCommand<any, any>>();
let removeGenerator: (() => void) | undefined;
function bindGenerator(session: CanvasSession, command: PluginCommand<any, any>) {
    generators.set(session.projectId, command);
    removeGenerator ??= builtinPlugin.extensions.contribute(commands, { id: command.command.id, value: {
        command: command.command, title: command.title,
        enabled: (input, context) => generators.get(context.canvas!.projectId)?.enabled?.(input, context) ?? false,
        run: (input, context) => {
            const handler = generators.get(context.canvas!.projectId);
            if (!handler) throw new PluginError("PLUGIN_PROJECT_CHANGED");
            return handler.run(input, context);
        },
    } });
    return () => {
        if (generators.get(session.projectId) === command) generators.delete(session.projectId);
        if (!generators.size) { removeGenerator?.(); removeGenerator = undefined; }
    };
}

type NodeGenerationOptions = {
    foreground: boolean;
    containerRef: RefObject<HTMLDivElement | null>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    capturePanel: (nodeId: string) => OpenNodePanel | null;
    setReferencePickerNodeId: Dispatch<SetStateAction<string | null>>;
    setExpandedBatchNodeIds: Dispatch<SetStateAction<Set<string>>>;
};

export function useNodeGeneration(session: CanvasSession, { foreground, containerRef, setDialogNodeId, capturePanel, setReferencePickerNodeId, setExpandedBatchNodeIds }: NodeGenerationOptions) {
    const generatedPositions = useRef(new Map<string, { x: number; y: number }>());
    const placeNodes = useCallback((nodes: CanvasNodeData[], openNodeId?: string) => {
        const snapshot = session.getSnapshot();
        const placement = readGenerationPlacement(containerRef.current, snapshot.viewport.k, openNodeId);
        const existing = [...snapshot.nodes];
        return nodes.map((node) => {
            const placed = placeGeneratedNode(node, existing, placement, openNodeId && node.id !== openNodeId ? "down" : "right");
            existing.push(placed);
            generatedPositions.current.set(placed.id, { ...placed.position });
            return placed;
        });
    }, [session, containerRef]);
    const [stopConfirmations, setStopConfirmations] = useState<(NodeStopConfirmation & { id: string; pending: boolean })[]>([]);
    const presentStop = useCallback((choice: NodeStopConfirmation) => {
        const id = nanoid();
        setStopConfirmations(current => [...current, {
            ...choice, id, pending: false,
            accept: () => {
                setStopConfirmations(items => items.map(item => item.id === id ? { ...item, pending: true } : item));
                return choice.accept();
            },
        }]);
        return () => setStopConfirmations(current => current.filter(item => item.id !== id));
    }, []);
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const addAsset = useAssetStore((state) => state.addAsset);
    const projectId = session.projectId;
    const nodesRef = useMemo(() => ({ get current() { return session.getSnapshot().nodes; } }), [session]);
    const connectionsRef = useMemo(() => ({ get current() { return session.getSnapshot().connections; } }), [session]);
    const [runningNodeId, setRunningNodeId] = useState<string | null>(null);
    const setGenerationNodes = useCallback((value: SetStateAction<CanvasNodeData[]>) => {
        session.updateDocument((document) => ({ ...document, nodes: typeof value === "function" ? value(document.nodes) : value }), { source: { kind: "system", id: "generation" }, history: false });
    }, [session]);
    const generationRequestsRef = useRef(new Map<string, CanvasGenerationRequest>());
    const cancelTask = useCallback((signal: AbortSignal) => {
        for (const request of generationRequestsRef.current.values()) if (request.controller.signal === signal) request.controller.abort();
    }, []);
    const task = useCanvasTasks(session, cancelTask);
    const applyResult = useCallback((nodeId: string, kind: "image" | "video" | "text" | "audio", signal: AbortSignal, update: (nodes: CanvasNodeData[]) => CanvasNodeData[], taskId?: string) => {
        signal.throwIfAborted();
        if (models.tasks && taskId && !task.canApply(taskId, nodeId, signal)) throw new ModelExecutionError("MODEL_TASK_CANCELLED");
        const document = session.getSnapshot();
        const target = document.nodes.find((node) => node.id === nodeId);
        if (!target) return false;
        let nodes = update(document.nodes);
        const anchor = generatedPositions.current.get(nodeId);
        const result = nodes.find(node => node.id === nodeId);
        if (anchor && result && result !== target) {
            const moved = anchor.x !== target.position.x || anchor.y !== target.position.y;
            const resized = target.width !== result.width || target.height !== result.height;
            if (moved || resized) {
                generatedPositions.current.delete(nodeId);
                const anchored = { ...result, position: target.position };
                const settled = moved ? anchored : placeGeneratedNode(anchored, nodes, readGenerationPlacement(containerRef.current, document.viewport.k));
                nodes = nodes.map(node => node.id === nodeId ? settled : node);
            }
        }
        if (nodes.find((node) => node.id === nodeId) === target) return false;
        const commit = () => session.updateDocument(() => ({ nodes, connections: document.connections }), { source: { kind: "system", id: "generation" }, history: false });
        if (models.tasks && taskId && (kind === "image" || kind === "video" || kind === "audio")) {
            nodes = nodes.map((node) => node.id === nodeId ? { ...node, metadata: { ...node.metadata, tasks: node.metadata?.tasks?.filter((binding) => binding.taskId !== taskId) } } : node);
            task.commitMedia(taskId, signal, commit);
        } else {
            commit();
            if (models.tasks && taskId) task.applied(taskId, signal);
        }
        emitPluginEvent("result.applied", { projectId: session.projectId, kind, nodeIds: [nodeId], ...(taskId ? { taskId } : {}) });
        const applied = nodes.find((node) => node.id === nodeId);
        if (!session.tutorial && applied) registerCanvasNodeAsset(session.projectId, applied, "生成");
        return true;
    }, [session, containerRef, task.canApply, task.applied, task.commitMedia]);

    const applyImageResult = useCallback<ApplyCanvasImageResult>(async ({ nodeId, signal, taskId, write }, url, update, onAccepted) => {
        if (taskId && !task.canApply(taskId, nodeId, signal)) throw new ModelExecutionError("MODEL_TASK_CONFLICT");
        const current = session.getSnapshot().nodes.find((node) => node.id === nodeId);
        if (write && (!current || !pendingWebImageWrite(current, write))) return false;
        const image = await prepareImage(url, signal, write?.storageKey);
        signal.throwIfAborted();
        const revision = session.getSnapshot().revision;
        let applied: boolean;
        try {
            applied = applyResult(nodeId, "image", signal, (nodes) => {
                const target = nodes.find((node) => node.id === nodeId);
                if (write && (!target || !pendingWebImageWrite(target, write))) return nodes;
                return update(nodes, image).map((node) => write && node.id === nodeId && node !== target ? clearWebImageWrite(node, write) : node);
            }, taskId);
            if (!applied && taskId) task.applied(taskId, signal);
        } finally {
            // 结果已入图后，发布通知抛错也算受理。
            if (session.getSnapshot().revision !== revision) onAccepted();
        }
        if (applied && write) await session.flush();
        return applied;
    }, [applyResult, session, task.applied, task.canApply]);

    const applyImageResults = useCallback<ApplyCanvasImageResults>(async (target, urls, onAccepted) => {
        const { nodeId, signal, taskId, slotId, retry } = target;
        if (taskId && !task.canApply(taskId, nodeId, signal)) throw new ModelExecutionError("MODEL_TASK_CONFLICT");
        const { images, writes, error } = await prepareCanvasImageResults(session, target, urls);
        const merge = (nodes: CanvasNodeData[]) => nodes.map((node) => {
            if (node.id !== nodeId || slotId && !node.metadata?.images?.some((image) => image.id === slotId)) return node;
            if (writes.some((write) => write && !pendingWebImageWrite(node, write))) return node;
            let next = mergeImageResults(node, images, slotId, retry);
            for (const write of writes) if (write) next = clearWebImageWrite(next, write);
            return next;
        });
        if (!images.some(hasSavedImageResult)) {
            setGenerationNodes(merge);
            throw error ?? new ModelExecutionError("MODEL_RESULT_MISSING");
        }
        signal.throwIfAborted();
        const revision = session.getSnapshot().revision;
        let applied: boolean;
        try { applied = applyResult(nodeId, "image", signal, merge, taskId); }
        finally { if (session.getSnapshot().revision !== revision) onAccepted(); }
        if (applied && writes.some(Boolean)) await session.flush();
        if (error) throw error;
        return applied;
    }, [applyResult, session, setGenerationNodes, task.canApply]);

    useEffect(() => () => {
        generationRequestsRef.current.forEach(({ controller, release }) => { release(); controller.abort(); });
        generationRequestsRef.current.clear();
        generatedPositions.current.clear();
    }, [projectId]);
    useEffect(() => session.subscribe(() => {
        const nodes = new Map(session.getSnapshot().nodes.map((node) => [node.id, node]));
        for (const request of generationRequestsRef.current.values()) {
            const node = nodes.get(request.targetNodeId);
            const target = request.mediaTarget;
            if (!node || target && (node.type !== target.type || target.originType !== undefined && nodes.get(request.originNodeId)?.type !== target.originType || target.slotId !== undefined && !node.metadata?.images?.some((image) => image.id === target.slotId)) ||
                request.webVideoSubmissionId && !request.webVideoTask && (node.type !== CanvasNodeType.Video || node.metadata?.webVideoSubmissionId !== request.webVideoSubmissionId)) request.controller.abort(new PluginError("PLUGIN_INACTIVE"));
        }
    }), [session]);
    useEffect(() => session.on("document.committed", (event) => {
        if (event.operation === "transact" && !event.removedNodeIds?.length) return;
        for (const request of generationRequestsRef.current.values()) {
            if (event.operation === "undo" || event.operation === "redo") request.controller.abort();
            else if (request.mediaTarget && request.mediaTarget.revision < event.revision && event.removedNodeIds?.some((id) => id === request.targetNodeId || id === request.originNodeId)) {
                request.controller.abort(new PluginError("PLUGIN_INACTIVE"));
            }
        }
    }), [session]);


    const startGenerationRequest = useCallback((nodeId: string, originId: string, runningId?: string, controller?: AbortController, parent?: AbortSignal) => {
        const requests = generationRequestsRef.current;
        const previous = requests.get(nodeId);
        const active = startNodeGenerationRequest(requests, session.signal, nodeId, originId, runningId, controller, parent);
        const request = requests.get(nodeId)!;
        if (previous !== request && !session.tutorial) {
            const release = request.release;
            const endRun = beginProjectRun(`canvas:${session.projectId}`);
            request.release = () => { request.release = release; release(); endRun(); };
        }
        return active;
    }, [session]);

    const finishGenerationRequest = useCallback((targetNodeId: string, controller: AbortController) => {
        task.finish(targetNodeId, controller.signal);
        const request = generationRequestsRef.current.get(targetNodeId);
        if (request?.controller !== controller || controller.signal.reason?.message === "task-stop") return false;
        request.release();
        generationRequestsRef.current.delete(targetNodeId);
        generatedPositions.current.delete(targetNodeId);
        return true;
    }, []);

    const releaseWebSubmission = useCallback((nodeId: string, submissionId: string, error?: unknown) => {
        if (session.signal.aborted || session.getSnapshot().nodes.find((node) => node.id === nodeId)?.metadata?.webVideoSubmissionId !== submissionId) return;
        const request = generationRequestsRef.current.get(nodeId);
        if (request?.webVideoSubmissionId === submissionId) request.webVideoSubmissionId = undefined;
        const errorDetails = error && !isGenerationCanceled(error) && !(error instanceof ModelExecutionError && error.code === "MODEL_RESULT_MISSING")
            ? generationErrorMessage(error) : undefined;
        setGenerationNodes((nodes) => nodes.map((node) => node.id === nodeId ? resetWebVideoSubmission(node, errorDetails) : node));
    }, [session, setGenerationNodes]);

    const mediaReceipt = useCallback((nodeId: string, signal: AbortSignal, taskId: string | undefined, onAccepted: () => void) => {
        if (taskId && !task.canApply(taskId, nodeId, signal)) throw new ModelExecutionError("MODEL_TASK_CONFLICT");
        return { onAccepted: () => {
            // 图已受理，发布通知抛错也能确认当前任务的结果。
            if (taskId) task.applied(taskId, signal);
            onAccepted();
        } };
    }, [task.canApply, task.applied]);

    const observeWebVideo = useCallback(async (request: CanvasGenerationRequest, binding: CanvasWebVideoTask, options?: { previous?: CanvasWebVideoTask; originalFingerprint?: string; onAccepted?: () => void }) => {
        const { signal } = request.controller;
        request.webVideoTask = binding;
        let accepted = false;
        try {
            await readWebVideoTaskResult(session, binding, () => useConfigStore.getState().config, signal, (video) => applyResult(binding.nodeId, "video", signal, (nodes) =>
                nodes.map((node) => isWebVideoTaskOwner(projectId, node, binding) && sameWebVideoTask(node.metadata?.webVideoTask, binding) ? applyGeneratedVideo(node, video) : node),
                binding.id,
            ), { expected: options?.previous ?? null, originalFingerprint: options?.originalFingerprint, onAccepted: () => { accepted = true; options?.onAccepted?.(); } });
        } catch (error) {
            if (accepted) throw error;
            signal.throwIfAborted();
            session.signal.throwIfAborted();
            const current = session.getSnapshot().nodes.find((node) => node.id === binding.nodeId);
            if (!current || !isWebVideoTaskOwner(projectId, current, binding) || !sameWebVideoTask(current.metadata?.webVideoTask, binding) || generationRequestsRef.current.get(binding.nodeId) !== request) throw new PluginError("PLUGIN_INACTIVE", { cause: error });
            const failed = isVideoTaskFailed(error);
            const errorDetails = generationErrorMessage(failed ? new ModelExecutionError("MODEL_TASK_FAILED") : error);
            setGenerationNodes((nodes) => nodes.map((node) => node.id === binding.nodeId
                ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails, webVideoTask: failed ? undefined : binding, mediaRegenerate: failed ? undefined : node.metadata?.mediaRegenerate } } : node));
            throw error;
        }
    }, [projectId, session, applyResult, setGenerationNodes]);

    const completeAudioNodeTask = useCallback(async (nodeId: string, sourceId: string, config: AiConfig, prompt: string, signal: AbortSignal, onAccepted: () => void) => {
        const request = generationRequestsRef.current.get(nodeId);
        if (!request || request.controller.signal !== signal || session.getSnapshot().nodes.find((node) => node.id === nodeId)?.type !== CanvasNodeType.Audio) throw new PluginError("PLUGIN_INACTIVE");
        request.mediaTarget = { type: CanvasNodeType.Audio, revision: session.getSnapshot().revision };
        const options = task.options(nodeId, sourceId, signal);
        const result = await requestAudioGeneration(config, prompt, options);
        await session.commitMediaResult({ input: result }, signal, (audio) => applyResult(nodeId, "audio", signal, (nodes) =>
            nodes.map((node) => node.id === nodeId && node.type === CanvasNodeType.Audio
                ? { ...node, metadata: writeMediaResult(node.metadata, { ...audioMetadata(audio), prompt, ...buildAudioGenerationMetadata(config) }) } : node), options.taskId),
            mediaReceipt(nodeId, signal, options.taskId, onAccepted));
    }, [session, task.options, applyResult, mediaReceipt]);

    const completeVideoNodeTask = useCallback(
        async (nodeId: string, submissionId: string | undefined, config: AiConfig, prompt: string, images: Parameters<typeof createVideoGenerationTask>[2], signal: AbortSignal, onAccepted: () => void, extra: CanvasNodeData["metadata"] = {}, videos: ReferenceVideo[] = [], audios: ReferenceAudio[] = []) => {
            const request = generationRequestsRef.current.get(nodeId);
            if (!request || request.controller.signal !== signal) throw new PluginError("PLUGIN_INACTIVE");
            signal.throwIfAborted();
            request.mediaTarget = { type: CanvasNodeType.Video, revision: session.getSnapshot().revision };
            if (submissionId) {
                const node = session.getSnapshot().nodes.find((item) => item.id === nodeId);
                if (node?.type !== CanvasNodeType.Video || node.metadata?.webVideoSubmissionId !== submissionId) throw new PluginError("PLUGIN_INACTIVE");
                request.webVideoSubmissionId = submissionId;
            }
            const options = task.options(nodeId, request.originNodeId, signal);
            const originalFingerprint = submissionId ? await videoChannelFingerprint(config, config.model || config.videoModel, submissionId) : undefined;
            signal.throwIfAborted();
            const videoTask = await createVideoGenerationTask(config, prompt, images, { ...options, videos, audios });
            signal.throwIfAborted();
            if (generationRequestsRef.current.get(nodeId) !== request) throw new PluginError("PLUGIN_INACTIVE");
            if (videoTask.result) {
                await session.commitMediaResult(await resolveGeneratedVideo(videoTask.result, signal), signal, (video) => {
                    request.webVideoSubmissionId = undefined;
                    return applyResult(nodeId, "video", signal, (nodes) => nodes.map((node) =>
                        node.id === nodeId && node.type === CanvasNodeType.Video && node.metadata?.webVideoSubmissionId === submissionId && !node.metadata?.webVideoTask ? applyGeneratedVideo(node, video) : node), options.taskId);
                }, mediaReceipt(nodeId, signal, options.taskId, onAccepted));
                return;
            }
            if (submissionId) {
                const binding: CanvasWebVideoTask = { projectId, nodeId, sourceId: request.originNodeId, runId: submissionId, id: videoTask.id, model: videoTask.model, scriptId: videoTask.scriptId, script: videoTask.script, paused: false };
                await observeWebVideo(request, binding, { originalFingerprint, onAccepted });
                return;
            }
            if (videoTask.id !== options.taskId) throw new ModelExecutionError("MODEL_TASK_CONFLICT");
            const result = await waitForVideoGenerationTask(config, videoTask, options);
            await session.commitMediaResult(await resolveGeneratedVideo(result, signal), signal, (video) => applyResult(nodeId, "video", signal, (nodes) => nodes.map((item) =>
                item.id === nodeId && item.type === CanvasNodeType.Video ? applyGeneratedVideo(item, video, { prompt, model: config.model, ...extra }) : item), videoTask.id), mediaReceipt(nodeId, signal, options.taskId, onAccepted));
        },
        [projectId, session, observeWebVideo, applyResult, mediaReceipt],
    );

    const pollVideoNodeTask = useCallback(
        async (node: CanvasNodeData, automatic = false, parentSignal?: AbortSignal) => {
            const saved = node.metadata?.webVideoTask;
            if (!saved || !isWebVideoTaskOwner(projectId, node, saved)) throw new ModelExecutionError("MODEL_TASK_CONFLICT");
            if (models.tasks) throw new ModelExecutionError("MODEL_CONFIG_MISSING");
            if (automatic && saved.paused) return;
            const active = generationRequestsRef.current.get(node.id);
            if (active && !active.controller.signal.aborted) throw new PluginError("PLUGIN_INACTIVE");
            const controller = startGenerationRequest(node.id, saved.sourceId, node.id, new AbortController(), parentSignal);
            const request = generationRequestsRef.current.get(node.id)!;
            setRunningNodeId(node.id);
            try {
                await observeWebVideo(request, saved.paused ? { ...saved, paused: false } : saved, { previous: saved });
            } catch (error) {
                if (!automatic && !controller.signal.aborted && !session.signal.aborted && error instanceof ModelExecutionError && error.code === "MODEL_CONFIG_MISSING") openConfigDialog(true, "builtin:channels", saved.model);
                throw error;
            } finally {
                if (finishGenerationRequest(node.id, controller)) setRunningNodeId((current) => current === node.id ? null : current);
            }
        },
        [projectId, session, finishGenerationRequest, openConfigDialog, startGenerationRequest, observeWebVideo],
    );

    const stopGenerationByRunningId = useCallback(async (runningId: string, original?: ReadonlySet<AbortController>) => {
        let historyChanged = false;
        const unsubscribe = session.on("document.committed", ({ operation }) => { if (operation === "undo" || operation === "redo") historyChanged = true; });
        const stop = async (nodeId: string, signal: AbortSignal) => {
            const request = generationRequestsRef.current.get(nodeId);
            const binding = request?.webVideoTask;
            if (!binding) {
                if (!request?.webVideoSubmissionId || request.controller.signal !== signal) return task.stop(nodeId, signal);
                const submissionId = request.webVideoSubmissionId;
                releaseWebSubmission(nodeId, submissionId);
                await session.flush();
                return false;
            }
            if (request.controller.signal !== signal) return false;
            await saveWebVideoTask(session, { ...binding, paused: true }, session.signal, binding);
            return true;
        };
        try {
            await stopNodeGenerationRequests(runningId, generationRequestsRef.current, stop, (ids, finished) => {
                if (session.signal.aborted) return;
                setRunningNodeId((current) => current !== null && finished.has(current) ? null : current);
                if (!ids.size || historyChanged) return;
                setGenerationNodes((prev) => prev.map((node) => {
                    if (!ids.has(node.id) || node.metadata?.tasks?.length || node.metadata?.status !== NODE_STATUS_LOADING) return node;
                    const showCancellation = node.metadata.mediaRegenerate || (node.type === CanvasNodeType.Text && node.metadata.content);
                    const hasContent = node.metadata.storageKey || node.metadata.content;
                    return { ...node, metadata: {
                        ...node.metadata, status: showCancellation ? NODE_STATUS_ERROR : hasContent ? NODE_STATUS_SUCCESS : NODE_STATUS_IDLE,
                        errorDetails: showCancellation ? "请求已取消" : undefined,
                        mediaRegenerate: node.metadata.webVideoTask ? node.metadata.mediaRegenerate : undefined, textReplaceIds: undefined, imageReplaceIds: undefined, webImageWrites: undefined,
                        images: node.metadata.images?.map((image) => image.status === NODE_STATUS_LOADING ? failImageResult(image, "请求已取消") : image),
                        texts: node.metadata.texts?.map((text) => text.status === NODE_STATUS_LOADING ? { ...text, status: NODE_STATUS_ERROR, errorDetails: "请求已取消" } : text),
                    } };
                }));
            }, original);
        } finally {
            unsubscribe();
        }
    }, [session, setGenerationNodes, releaseWebSubmission, task.stop]);


    useEffect(() => {
        if (models.tasks) {
            for (const node of nodesRef.current) {
                const bindings = node.metadata?.tasks?.filter((binding) => isCanvasTaskBinding(projectId, node, binding));
                if (!bindings?.length) continue;
                const controller = startGenerationRequest(node.id, bindings[0].sourceId);
                void task.restore({ ...node, metadata: { ...node.metadata, tasks: bindings } }, controller).catch((error) => {
                    if (!controller.signal.aborted) toast.error(generationErrorMessage(error), workbenchMessageOptions.error);
                }).finally(() => finishGenerationRequest(node.id, controller));
            }
            return;
        }
        const recover = () => {
            for (const node of session.getSnapshot().nodes) {
                if (!hasResumableVideoTask(projectId, node, false)) continue;
                const active = generationRequestsRef.current.get(node.id);
                if (active && !active.controller.signal.aborted) continue;
                void handlers.current.pollVideoNodeTask(node, true).catch((error) => {
                    if (!session.signal.aborted && !isGenerationCanceled(error)) toast.error(generationErrorMessage(error), workbenchMessageOptions.error);
                });
            }
        };
        recover();
        return session.on("document.committed", ({ operation }) => {
            if (operation !== "undo" && operation !== "redo") return;
            if (session.getSnapshot().nodes.some((node) => node.metadata?.webVideoSubmissionId)) setGenerationNodes((nodes) => nodes.map((node) => resetWebVideoSubmission(node)));
            recover();
        });
        // 配置和普通编辑更新不会自行恢复或新建任务。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [session]);


    const handleGenerateNode = useCallback(
        async (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string, commandContext: CommandContext, retryText = false, imageRetry?: CanvasImageGenerationSnapshot) => {
            const commitCanvas = (ops: CanvasDocumentOp[], nodeIds?: string[]) => commitHostTransaction(commandContext.canvas!, ops, nodeIds ? { selection: { nodeIds, connectionId: null } } : undefined);
            const sourceNode = nodesRef.current.find((node) => node.id === nodeId);
            if (!sourceNode) throw new PluginError("PLUGIN_NOT_FOUND");
            if (generationRequestsRef.current.has(nodeId) || hasUpscaleJob(session, nodeId)) throw new PluginError("PLUGIN_INACTIVE");
            if (sourceNode.type === CanvasNodeType.Config && mode !== (sourceNode.metadata?.generationMode ?? "image")) throw new PluginError("PLUGIN_OPERATION_FAILED");
            const definition = getNodeDefinition(sourceNode.type);
            if ((definition?.useBuiltinPanel && definition.useBuiltinPanel.mode !== mode) || sourceNode.type === CanvasNodeType.Group) throw new PluginError("PLUGIN_OPERATION_FAILED");
            const splitSource = mode === "image" ? sourceNode.metadata?.layerSplitSource : undefined;
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, sourceNode, mode),
                ...(splitSource && { model: sourceNode.metadata!.model!, count: "1", systemPrompt: "", nodeRegenerateBehavior: "overwrite" as const }),
                ...(imageRetry && { ...imageRetry, count: "1" }) };
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true, "builtin:channels", generationConfig.model);
                throw new ModelExecutionError("MODEL_CONFIG_MISSING");
            }

            // useBuiltinPanel.writeBackToSelf reuses built-in generation while writing the result back to the plugin node.
            // Image mode currently supports display-only nodes such as panoramas, with a useBuiltinPanel.promptPrefix.
            const builtinPanel = definition?.useBuiltinPanel;
            if (builtinPanel?.writeBackToSelf && builtinPanel.mode === "image") {
                const panel = capturePanel(nodeId);
                const scene = prompt;
                if (!scene) throw new PluginError("PLUGIN_OPERATION_FAILED");
                const fullPrompt = (builtinPanel.promptPrefix || "") + scene;
                const fixedRatio = builtinPanel.imageAspectRatio;
                const scale = inferMediaScale(generationConfig.size);
                const imageConfig = fixedRatio ? { ...generationConfig, size: computeMediaSize(scale === "auto" ? "2k" : scale, fixedRatio) } : generationConfig;
                const context = buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, fullPrompt, commandContext.scope);
                setRunningNodeId(nodeId);
                const controller = startGenerationRequest(nodeId, nodeId, nodeId, new AbortController(), AbortSignal.any([commandContext.signal, context.signal]));
                generationRequestsRef.current.get(nodeId)!.mediaTarget = { type: sourceNode.type, revision: session.getSnapshot().revision };
                let accepted = false;
                const write = reserveWebImageWrite(session, nodeId, "self");
                try {
                    commitCanvas([{ type: "update_node", id: nodeId, metadata: { mediaKind: "image", prompt: scene, ...(write && { model: generationConfig.model, webImageWrites: [write] }), status: NODE_STATUS_LOADING, errorDetails: undefined } }]);
                    if (write) await session.flush();
                    controller.signal.throwIfAborted();
                    const refs = context.referenceImages;
                    const options = { ...task.options(nodeId, nodeId, controller.signal), referenceVideos: context.referenceVideos };
                    const image = refs.length
                        ? await requestEdit({ ...imageConfig, count: "1" }, context.prompt, refs, options).then((items) => items[0])
                        : await requestGeneration({ ...imageConfig, count: "1" }, context.prompt, options).then((items) => items[0]);
                    const applied = await applyImageResult({ nodeId, signal: controller.signal, taskId: options.taskId, write }, image.dataUrl, (prev, uploaded) => {
                        if (getNodeDefinition(sourceNode.type) !== definition) throw new PluginError("PLUGIN_INACTIVE");
                        return prev.map((node) => node.id === nodeId && node.type === sourceNode.type ? { ...node, metadata: { ...node.metadata, ...imageMetadata(uploaded), prompt: scene, model: generationConfig.model, status: NODE_STATUS_SUCCESS, errorDetails: undefined } } : node);
                    }, () => { accepted = true; });
                    if (!applied) throw new PluginError("PLUGIN_INACTIVE");
                    if (panel && getNodeDefinition(sourceNode.type) === definition) panel.close();
                } catch (error) {
                    if (!accepted && !controller.signal.aborted && !isGenerationCanceled(error) && getNodeDefinition(sourceNode.type) === definition) {
                        const errorDetails = generationErrorMessage(error);
                        setGenerationNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails, webImageWrites: undefined } } : node)));
                    }
                    throw error;
                } finally {
                    if (finishGenerationRequest(nodeId, controller)) setRunningNodeId((current) => current === nodeId ? null : current);
                }
                return;
            }

            const sourceTextContent = sourceNode.type === CanvasNodeType.Text ? sourceNode.metadata?.content || "" : "";
            const editingTextNode = mode === "text" && Boolean(sourceTextContent);
            const sourceResource = readNodeResource(sourceNode, "execute", commandContext.scope);
            const generationContext = buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, editingTextNode ? `请根据要求修改以下文本。\n\n原文：\n${sourceTextContent}\n\n修改要求：\n${prompt}` : prompt, commandContext.scope);
            const webVideoSubmissionId = mode === "video" && !models.tasks ? crypto.randomUUID() : undefined;
            const connectedOutput = mode === "image" && sourceNode.type === CanvasNodeType.Config
                ? getConfigImageOutput(nodeId, nodesRef.current, connectionsRef.current)
                : mode === "image" && sourceNode.type !== CanvasNodeType.Image
                ? nodesRef.current.find((node) => node.id === sourceNode.metadata?.imageOutputNodeId &&
                    node.type === CanvasNodeType.Image && node.metadata?.imageGenerationSourceId === nodeId &&
                    connectionsRef.current.some((edge) => edge.fromNodeId === nodeId && edge.toNodeId === node.id))
                : undefined;
            if (connectedOutput && (generationRequestsRef.current.has(connectedOutput.id) || connectedOutput.metadata?.status === NODE_STATUS_LOADING || connectedOutput.metadata?.tasks?.length)) throw new PluginError("PLUGIN_INACTIVE");
            let regenerate = getNodeRegenerateBehavior(sourceNode, mode, generationConfig);
            if (retryText && regenerate) regenerate = "overwrite";
            const createResultNode = regenerate === "new-node";
            const target = connectedOutput ?? (sourceNode.type === mode && !createResultNode ? sourceNode : createCanvasNode(mode, {
                x: sourceNode.position.x + sourceNode.width + 96 + getNodeSpec(mode).width / 2,
                y: sourceNode.position.y + sourceNode.height / 2,
            }));
            const rootId = target.id;
            const effectivePrompt = splitSource ? layerSplitPrompt : imageRetry?.prompt ?? generationContext.prompt;
            setRunningNodeId(nodeId);
            const controller = startGenerationRequest(nodeId, nodeId, nodeId, new AbortController(), AbortSignal.any([commandContext.signal, generationContext.signal, ...(sourceResource ? [sourceResource.signal] : [])]));
            const begin = (metadata: CanvasNodeMetadata) => {
                if (sourceNode.type === CanvasNodeType.Config) commitCanvas([{ type: "update_node", id: nodeId, metadata: { composerContent: prompt } }]);
                const changes = { ...(mode === "image" && rootId !== nodeId ? { imageGenerationSourceId: nodeId } : {}), status: NODE_STATUS_LOADING, errorDetails: undefined, tasks: undefined, prompt: effectivePrompt, composerContent: prompt, ...metadata };
                if (rootId === nodeId || connectedOutput) {
                    commitCanvas([{ type: "update_node", id: rootId, metadata: target.metadata?.upscale ? { ...changes, upscale: undefined } : changes }]);
                    if (rootId !== nodeId) startGenerationRequest(rootId, nodeId, nodeId, controller);
                } else {
                    commitCanvas([
                        { type: "add_node", node: placeNodes([{ ...target, metadata: { ...target.metadata, ...changes } }])[0] },
                        { type: "connect_nodes", connection: { id: nanoid(), fromNodeId: nodeId, toNodeId: rootId } },
                        ...(mode === "image" ? [{ type: "update_node" as const, id: nodeId, metadata: { imageOutputNodeId: rootId } }] : []),
                    ]);
                    startGenerationRequest(rootId, nodeId, nodeId, controller);
                }
                controller.signal.throwIfAborted();
            };
            let resultAccepted = false;
            let pendingImageIds: string[] = [];
            try {
                if (!effectivePrompt && (mode === "audio" || mode === "text" && !generationContext.referenceImages.length && !generationContext.referenceVideos.length)) throw new PluginError("PLUGIN_OPERATION_FAILED");
                if (mode === "image") {
                    const count = getGenerationCount(generationConfig.count);
                    const sourceReference = sourceResource?.kind === "image" && (sourceResource.storageKey || sourceResource.url)
                        ? [{ id: sourceNode.id, name: `${sourceNode.title || sourceNode.id}.png`, type: sourceNode.metadata?.mimeType || "image/png", dataUrl: sourceResource.url, storageKey: sourceResource.storageKey }] : [];
                    const savedReferences = imageRetry ? resolveMetadataReferences(imageRetry.references) : undefined;
                    const referenceImages = splitSource ? [{ id: splitSource.id, name: "原图", type: splitSource.mimeType, storageKey: splitSource.storageKey, dataUrl: splitSource.content }]
                        : savedReferences ? savedReferences.images
                        : generationContext.referenceImages.length ? generationContext.referenceImages : sourceReference;
                    const referenceVideos = splitSource ? [] : savedReferences?.videos ?? generationContext.referenceVideos;
                    if (imageRetry?.generationType === "edit" && !referenceImages.length) throw new Error("参考图片已丢失，无法继续重试");
                    const generationType = referenceImages.length ? ("edit" as const) : ("generation" as const);
                    const generationMetadata = buildImageGenerationMetadata(generationType, generationConfig, count, referenceImages, referenceVideos);
                    const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                    const imageIds = Array.from({ length: count }, () => nanoid());
                    pendingImageIds = imageIds;
                    const writes = imageIds.map((id) => reserveWebImageWrite(session, rootId, "generate", id));
                    const generation = {
                        generationType, prompt: effectivePrompt, model: generationConfig.model,
                        size: generationConfig.size, quality: generationConfig.quality, background: generationConfig.background,
                        systemPrompt: generationConfig.systemPrompt, references: generationMetadata.references || [],
                    };
                    const images = splitSource ? [] : [...(target.metadata?.images || [])];
                    let primaryImageId = images.find((image) => image.id === target.metadata?.primaryImageId)?.id;
                    if (!splitSource && !primaryImageId && (target.metadata?.storageKey || target.metadata?.content)) {
                        primaryImageId = images.find((image) => image.storageKey && image.storageKey === target.metadata?.storageKey || image.content && image.content === target.metadata?.content)?.id;
                        if (!primaryImageId) {
                            primaryImageId = nanoid();
                            images.unshift({
                                id: primaryImageId, status: NODE_STATUS_SUCCESS, content: target.metadata?.content || "",
                                ...(target.metadata?.generationType ? { generation: { generationType: target.metadata.generationType, prompt: target.metadata.prompt || "", model: target.metadata.model || "", size: target.metadata.size || "auto", quality: target.metadata.quality || "auto", background: target.metadata.background || "", systemPrompt: typeof target.metadata.systemPrompt === "string" ? target.metadata.systemPrompt : undefined, references: target.metadata.references || [] } } : {}),
                                storageKey: target.metadata?.storageKey, naturalWidth: target.metadata?.naturalWidth || target.width,
                                naturalHeight: target.metadata?.naturalHeight || target.height,
                                bytes: target.metadata?.bytes || 0, mimeType: target.metadata?.mimeType || "image/png",
                            });
                        }
                    }
                    begin({
                        ...generationMetadata,
                        ...(writes[0] && { webImageWrites: writes.filter((write) => write !== undefined) }),
                        images: [...images, ...imageIds.map((id) => ({ id, status: NODE_STATUS_LOADING, content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "", generation }))],
                        primaryImageId,
                        imageReplaceIds: regenerate === "overwrite" ? images.map((image) => image.id) : undefined,
                    });
                    generationRequestsRef.current.get(rootId)!.mediaTarget = { revision: session.getSnapshot().revision, type: CanvasNodeType.Image, originType: sourceNode.type };
                    setDialogNodeId(nodeId);
                    if (writes[0]) await session.flush();
                    controller.signal.throwIfAborted();

                    let hasFailure = false;
                    let firstError = "";
                    let firstFailure: unknown;
                    const completed = await Promise.allSettled(
                        imageIds.map(async (imageId, index) => {
                            const write = writes[index];
                            const slot = new AbortController();
                            const options = { ...task.options(rootId, nodeId, controller.signal, imageId, slot), referenceVideos };
                            const signal = options.signal!;
                            const check = () => {
                                if (!session.getSnapshot().nodes.find((item) => item.id === rootId)?.metadata?.images?.some((image) => image.id === imageId)) slot.abort(new PluginError("PLUGIN_INACTIVE"));
                            };
                            const release = session.subscribe(check);
                            let accepted = false;
                            try {
                                check();
                                signal.throwIfAborted();
                                const images = splitSource
                                    ? await requestGeneration({ ...generationConfig, count: "1" }, effectivePrompt, { ...options, savedSystemPrompt: "" }, referenceImages)
                                    : referenceImages.length
                                    ? await requestEdit({ ...generationConfig, count: "1" }, effectivePrompt, referenceImages, { ...options, savedSystemPrompt: generationConfig.systemPrompt })
                                    : await requestGeneration({ ...generationConfig, count: "1" }, effectivePrompt, { ...options, savedSystemPrompt: generationConfig.systemPrompt });
                                const applied = await applyImageResults({ nodeId: rootId, slotId: imageId, signal, taskId: options.taskId, write }, images.map((image) => image.dataUrl), () => { accepted = true; resultAccepted = true; });
                                if (!applied) throw new PluginError("PLUGIN_INACTIVE");
                                signal.throwIfAborted();
                                return true;
                            } catch (error) {
                                if (accepted) throw error;
                                if (signal.aborted || isGenerationCanceled(error)) return false;
                                const errorDetails = generationErrorMessage(error);
                                if (!firstError) firstError = errorDetails;
                                if (!hasFailure) firstFailure = error;
                                hasFailure = true;
                                setGenerationNodes((prev) => prev.map((node) => {
                                    if (node.id !== rootId) return node;
                                    const current = write ? clearWebImageWrite(node, write) : node;
                                    const images = current.metadata?.images?.map((image) => image.id === imageId ? failImageResult(image, errorDetails) : image);
                                    return { ...current, metadata: { ...current.metadata, images } };
                                }));
                            } finally { release(); task.finish(rootId, signal); }
                            return false;
                        }),
                    );
                    controller.signal.throwIfAborted();
                    const failedReceipt = completed.find((result) => result.status === "rejected");
                    if (!resultAccepted && !hasFailure) throw failedReceipt?.reason ?? new PluginError("PLUGIN_INACTIVE");
                    setGenerationNodes((prev) =>
                        prev.map((node) =>
                            node.id === rootId
                                ? { ...node, metadata: { ...node.metadata, imageReplaceIds: node.metadata?.tasks?.length ? node.metadata.imageReplaceIds : undefined, status: node.metadata?.storageKey || node.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: node.metadata?.storageKey || node.metadata?.content ? undefined : firstError || node.metadata?.errorDetails || "全部图片生成失败" } }
                                : node,
                        ),
                    );
                    if (writes[0]) await session.flush();
                    if (failedReceipt) throw failedReceipt.reason;
                    if (hasFailure && resultAccepted) toast.error("部分图片生成失败", workbenchMessageOptions.error);
                    if (!resultAccepted) {
                        if (splitSource && firstError) throw new ModelExecutionError("MODEL_RESULT_MISSING", firstError);
                        throw firstFailure;
                    }
                    return;
                }

                if (mode === "video") {
                    const metadata = {
                        mediaRegenerate: regenerate === "append" || regenerate === "overwrite" ? regenerate : undefined,
                        webVideoSubmissionId, webVideoTask: undefined, model: generationConfig.model, size: generationConfig.size,
                        seconds: generationConfig.videoSeconds, vquality: generationConfig.vquality, generateAudio: generationConfig.videoGenerateAudio,
                        watermark: generationConfig.videoWatermark, videoMode: generationConfig.videoMode, references: generationReferences(generationContext),
                    };
                    begin(metadata);
                    await completeVideoNodeTask(rootId, webVideoSubmissionId, generationConfig, effectivePrompt, generationContext.referenceImages, controller.signal, () => { resultAccepted = true; }, metadata, generationContext.referenceVideos, generationContext.referenceAudios);
                    return;
                }
                if (mode === "audio") {
                    begin({
                        ...buildAudioGenerationMetadata(generationConfig),
                        mediaRegenerate: regenerate === "append" || regenerate === "overwrite" ? regenerate : undefined,
                    });
                    await completeAudioNodeTask(rootId, nodeId, generationConfig, effectivePrompt, controller.signal, () => { resultAccepted = true; });
                    return;
                }

                const textCount = getGenerationCount(String(sourceNode.metadata?.textCount || 1));
                const textIds = Array.from({ length: textCount }, () => nanoid());
                const keepPrevious = regenerate === "append" || regenerate === "overwrite";
                const previousTexts = keepPrevious ? sourceNode.metadata?.texts?.filter((text) => text.status === NODE_STATUS_SUCCESS && !!text.content) ?? [] : [];
                const previousContent = sourceNode.metadata?.content;
                const previousPrimary = previousTexts.find((text) => text.id === sourceNode.metadata?.primaryTextId)
                    ?? previousTexts.find((text) => text.content === previousContent);
                if (keepPrevious && !previousPrimary && previousContent) {
                    previousTexts.unshift({ id: nanoid(), content: previousContent, status: NODE_STATUS_SUCCESS });
                }
                begin({
                    model: generationConfig.model, reasoningEffort: generationConfig.reasoningEffort, textCount,
                    texts: [...previousTexts, ...textIds.map((id) => ({ id, status: NODE_STATUS_LOADING, content: "" } as const))],
                    primaryTextId: previousPrimary?.id ?? previousTexts[0]?.id ?? textIds[0],
                    textReplaceIds: regenerate === "overwrite" && previousTexts.length ? previousTexts.map((text) => text.id) : undefined,
                });
                setDialogNodeId(nodeId);
                let firstTextFailure: unknown;
                const results = await Promise.all(
                    textIds.map(async (textId): Promise<CanvasNodeText | null> => {
                        let streamed = "";
                        try {
                            const options = task.options(rootId, nodeId, controller.signal, textId);
                            const answer = await requestImageQuestion(
                                generationConfig,
                                buildNodeResponseMessages({ ...generationContext, prompt: effectivePrompt }),
                                (text) => {
                                    if (controller.signal.aborted || options.taskId && !task.canApply(options.taskId, rootId, controller.signal)) return;
                                    streamed = text;
                                    setGenerationNodes((prev) =>
                                        prev.map((node) =>
                                            node.id === rootId
                                                ? {
                                                      ...node,
                                                      metadata: {
                                                          ...node.metadata,
                                                          ...(node.metadata?.primaryTextId === textId ? { content: text } : {}),
                                                          texts: node.metadata?.texts?.map((item) => (item.id === textId ? { ...item, content: text } : item)),
                                                      },
                                                  }
                                                : node,
                                        ),
                                    );
                                },
                                options,
                            );
                            const content = answer || streamed;
                            applyResult(rootId, "text", controller.signal, (prev) =>
                                prev.map((node) =>
                                    node.id === rootId && node.metadata?.texts?.some((item) => item.id === textId)
                                        ? {
                                              ...node,
                                              metadata: replaceTextGroup({
                                                  ...node.metadata,
                                                  ...(node.metadata?.primaryTextId === textId ? { content } : {}),
                                                  texts: node.metadata?.texts?.map((item) => (item.id === textId ? { ...item, content, status: NODE_STATUS_SUCCESS } : item)),
                                              }, textId, content),
                                          }
                                        : node,
                                ),
                                options.taskId,
                            );
                            return { id: textId, status: NODE_STATUS_SUCCESS, content } satisfies CanvasNodeText;
                        } catch (error) {
                            if (controller.signal.aborted || isGenerationCanceled(error)) return null;
                            firstTextFailure ??= error;
                            const errorDetails = generationErrorMessage(error);
                            setGenerationNodes((prev) => prev.map((node) => (node.id === rootId ? { ...node, metadata: { ...node.metadata, texts: node.metadata?.texts?.map((item) => (item.id === textId ? { ...item, status: NODE_STATUS_ERROR, errorDetails } : item)) } } : node)));
                            return { id: textId, status: NODE_STATUS_ERROR, content: "", errorDetails } satisfies CanvasNodeText;
                        }
                    }),
                );
                controller.signal.throwIfAborted();
                const completedTexts = results.flatMap((item) => (item?.status === NODE_STATUS_SUCCESS ? [item] : []));
                const failedTexts = results.filter((item) => item?.status === NODE_STATUS_ERROR);
                const firstText = completedTexts[0];
                if ((regenerate === "append" || !firstText ? previousTexts.length : 0) + completedTexts.length <= 1) setExpandedBatchNodeIds((current) => new Set([...current].filter((id) => id !== rootId)));
                if (failedTexts.length && firstText) toast.error("部分文本生成失败", workbenchMessageOptions.error);
                setGenerationNodes((prev) =>
                    prev.map((node) => {
                        if (node.id === rootId) {
                            const successful = node.metadata?.texts?.filter((text) => text.status === NODE_STATUS_SUCCESS) ?? [];
                            const primaryText = successful.find((text) => text.id === node.metadata?.primaryTextId) ?? successful[0];
                            return {
                                ...node,
                                metadata: {
                                    ...node.metadata,
                                    content: primaryText?.content || "",
                                    texts: models.tasks ? node.metadata?.texts : successful,
                                    primaryTextId: primaryText?.id,
                                    textReplaceIds: node.metadata?.tasks?.length ? node.metadata.textReplaceIds : undefined,
                                    status: firstText ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                    errorDetails: firstText ? undefined : failedTexts[0]?.errorDetails || "生成失败",
                                },
                            };
                        }
                        return node;
                    }),
                );
                if (!firstText) throw firstTextFailure ?? new PluginError("PLUGIN_OPERATION_FAILED");
            } catch (error) {
                if (webVideoSubmissionId) {
                    releaseWebSubmission(rootId, webVideoSubmissionId, error);
                    throw error;
                }
                if (resultAccepted || controller.signal.aborted || isGenerationCanceled(error)) throw error;
                const errorDetails = generationErrorMessage(error);
                setGenerationNodes((prev) => prev.map((node) => {
                    if (node.id !== rootId || mode === "text" && node.metadata?.status === NODE_STATUS_ERROR) return node;
                    const status = mode === "image" && (node.metadata?.storageKey || node.metadata?.content) ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR;
                    const images = node.metadata?.images?.map((image) => pendingImageIds.includes(image.id) && image.status === NODE_STATUS_LOADING ? failImageResult(image, errorDetails) : image);
                    return { ...node, metadata: { ...node.metadata, status, errorDetails, images, imageReplaceIds: node.metadata?.tasks?.length ? node.metadata?.imageReplaceIds : undefined, webImageWrites: undefined, mediaRegenerate: node.metadata?.tasks?.length ? node.metadata?.mediaRegenerate : undefined } };
                }));
                throw error;
            } finally {
                if (pendingImageIds.length && controller.signal.aborted && !session.signal.aborted && controller.signal.reason?.message !== "task-stop" && generationRequestsRef.current.get(rootId)?.controller === controller) {
                    setGenerationNodes((nodes) => nodes.map((node) => node.id === rootId && !node.metadata?.tasks?.length ? { ...node, metadata: {
                        ...node.metadata,
                        status: node.metadata?.storageKey || node.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                        errorDetails: node.metadata?.storageKey || node.metadata?.content ? undefined : "生成已中断，请重试。",
                        webImageWrites: undefined,
                        imageReplaceIds: undefined,
                        images: node.metadata?.images?.map((image) => image.status === NODE_STATUS_LOADING ? failImageResult(image, "生成已中断，请重试。") : image),
                    } } : node));
                }
                if (rootId !== nodeId) finishGenerationRequest(rootId, controller);
                if (finishGenerationRequest(nodeId, controller)) setRunningNodeId((current) => current === nodeId ? null : current);
            }
        },
        [placeNodes, applyImageResult, applyImageResults, capturePanel, completeAudioNodeTask, completeVideoNodeTask, effectiveConfig, finishGenerationRequest, isAiConfigReady, openConfigDialog, startGenerationRequest],
    );

    const handleRetryNode = useCallback(
        async (node: CanvasNodeData, commandContext: CommandContext, imageId?: string) => {
            const commitCanvas = (ops: CanvasDocumentOp[]) => commitHostTransaction(commandContext.canvas!, ops);
            if (node.metadata?.upscale && !node.metadata.storageKey && !node.metadata.content) {
                retryUpscale(session, node);
                return;
            }
            if (node.type === CanvasNodeType.Video && node.metadata?.videoTrim) {
                await retryVideoTrimJob(session, node, commandContext.signal);
                return;
            }
            if (node.type === CanvasNodeType.Config) {
                await handleGenerateNode(node.id, node.metadata?.generationMode ?? "image", node.metadata?.composerContent ?? node.metadata?.prompt ?? "", commandContext);
                return;
            }
            const retryTarget = resolveNodeRetryTarget(projectId, node, imageId, Boolean(models.tasks));
            if (retryTarget.kind === "tasks") {
                if (generationRequestsRef.current.has(node.id)) throw new PluginError("PLUGIN_INACTIVE");
                const controller = startGenerationRequest(node.id, retryTarget.bindings[0].sourceId, node.id, new AbortController(), commandContext.signal);
                try {
                    const restored = await task.restore({ ...node, metadata: { ...node.metadata, tasks: retryTarget.bindings } }, controller, true);
                    controller.signal.throwIfAborted();
                    if (!restored) throw new PluginError("PLUGIN_OPERATION_FAILED");
                } finally { finishGenerationRequest(node.id, controller); }
                return;
            }
            if (retryTarget.kind === "video") {
                await pollVideoNodeTask(node, false, commandContext.signal);
                return;
            }
            if (node.type === CanvasNodeType.Text && !imageId && (node.metadata?.textCount || 1) > 1) {
                await handleGenerateNode(node.id, "text", node.metadata?.composerContent ?? node.metadata?.prompt ?? "", commandContext, true);
                return;
            }
            const retryImageId = node.type === CanvasNodeType.Image ? imageId ?? node.metadata?.primaryImageId ?? nanoid() : imageId;
            const savedImageMetadata = node.type === CanvasNodeType.Image ? ({ ...node.metadata, ...node.metadata?.images?.find((image) => image.id === retryImageId)?.generation }) : undefined;
            if (node.type === CanvasNodeType.Image) imageId = retryImageId;
            const hasSavedImageMetadata = Boolean(savedImageMetadata?.generationType);
            const generationConfig =
                hasSavedImageMetadata && savedImageMetadata
                    ? {
                          ...effectiveConfig,
                          model: savedImageMetadata.model || effectiveConfig.imageModel || effectiveConfig.model,
                          quality: savedImageMetadata.quality || effectiveConfig.quality,
                          size: savedImageMetadata.size || effectiveConfig.size,
                          background: savedImageMetadata.background ?? effectiveConfig.background,
                          systemPrompt: typeof savedImageMetadata.systemPrompt === "string" ? savedImageMetadata.systemPrompt : effectiveConfig.systemPrompt,
                          count: "1",
                      }
                    : { ...buildGenerationConfig(effectiveConfig, node, node.type === CanvasNodeType.Text ? "text" : node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : "image"), count: "1" };
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                openConfigDialog(true, "builtin:channels", generationConfig.model);
                throw new ModelExecutionError("MODEL_CONFIG_MISSING");
            }

            const context = hasSavedImageMetadata ? null : buildNodeGenerationContext(node.id, nodesRef.current, connectionsRef.current, node.metadata?.composerContent ?? node.metadata?.prompt ?? "", commandContext.scope);
            const prompt = savedImageMetadata?.prompt ?? context?.prompt ?? "";
            if (!prompt && !savedImageMetadata?.references?.length) {
                toast.warning("找不到提示词，无法重试", workbenchMessageOptions.warning);
                throw new PluginError("PLUGIN_OPERATION_FAILED");
            }
            const generationType = savedImageMetadata?.generationType;
            const useReferenceImages = generationType ? generationType === "edit" : Boolean(context?.referenceImages.length);
            if (node.type === CanvasNodeType.Image) {
                const saved = hasSavedImageMetadata ? resolveMetadataReferences(savedImageMetadata?.references ?? []) : undefined;
                const references = saved?.images ?? (useReferenceImages ? context?.referenceImages.length ? context.referenceImages : sourceNodeReferenceImages(node, commandContext.scope) : []);
                const videos = saved?.videos ?? context?.referenceVideos ?? [];
                if (useReferenceImages && !references.length) throw new Error("参考图片已丢失，无法继续重试");
                const metadata = buildImageGenerationMetadata(useReferenceImages ? "edit" : "generation", generationConfig, 1, references, videos);
                await handleGenerateNode(node.id, "image", prompt, commandContext, false, {
                    generationType: useReferenceImages ? "edit" : "generation", prompt, model: generationConfig.model,
                    size: generationConfig.size, quality: generationConfig.quality, background: generationConfig.background,
                    systemPrompt: generationConfig.systemPrompt, references: metadata.references ?? [],
                });
                return;
            }
            const sourceResource = useReferenceImages && !hasSavedImageMetadata ? readNodeResource(node, "execute", commandContext.scope) : null;
            setRunningNodeId(node.id);
            const webVideoSubmissionId = node.type === CanvasNodeType.Video && !models.tasks ? crypto.randomUUID() : undefined;
            const controller = startGenerationRequest(node.id, node.id, node.id, new AbortController(), AbortSignal.any([commandContext.signal, ...(context ? [context.signal] : []), ...(sourceResource ? [sourceResource.signal] : [])]));
            const imageRetry = node.type !== CanvasNodeType.Text && node.type !== CanvasNodeType.Audio && node.type !== CanvasNodeType.Video;
            const write = imageRetry ? reserveWebImageWrite(session, node.id, "retry", imageId) : undefined;
            if (imageRetry) {
                generationRequestsRef.current.get(node.id)!.mediaTarget = { revision: session.getSnapshot().revision, type: node.type, originType: node.type, slotId: imageId };
            }

            let resultAccepted = false;
            try {
                commitCanvas([{ type: "update_node", id: node.id, metadata: { status: NODE_STATUS_LOADING, errorDetails: undefined, webVideoSubmissionId, mediaRegenerate: undefined, textReplaceIds: undefined, imageReplaceIds: undefined, ...(write && { webImageWrites: [write] }), images: imageRetry && !node.metadata?.images?.length ? imageResultSlots(node, 1, imageId) : node.metadata?.images?.map((image) => image.id === imageId ? { ...image, status: NODE_STATUS_LOADING, errorDetails: undefined } : image) } }]);
                if (write) await session.flush();
                const references = savedImageMetadata?.references ?? node.metadata?.references;
                const saved = references && (hasSavedImageMetadata || node.type === CanvasNodeType.Video) ? resolveMetadataReferences(references) : undefined;
                const retryImages = saved?.images ?? (useReferenceImages ? (context?.referenceImages.length ? context.referenceImages : sourceNodeReferenceImages(node, commandContext.scope)) : []);
                if (hasSavedImageMetadata && useReferenceImages && !saved?.images.length) throw new Error("参考图片已丢失，无法继续重试");
                controller.signal.throwIfAborted();
                if (node.type === CanvasNodeType.Text) {
                    if (!context) throw new PluginError("PLUGIN_OPERATION_FAILED");
                    const slotId = node.metadata?.primaryTextId;
                    const options = task.options(node.id, node.id, controller.signal, slotId);
                    const updateText = (content: string, status: typeof NODE_STATUS_LOADING | typeof NODE_STATUS_SUCCESS) => (nodes: CanvasNodeData[]) => nodes.map((item) => {
                        if (item.id !== node.id) return item;
                        const metadata = item.metadata;
                        return { ...item, metadata: {
                            ...metadata, prompt, status,
                            ...(!slotId || metadata?.primaryTextId === slotId ? { content } : {}),
                            texts: metadata?.texts?.map((text) => text.id === slotId ? { ...text, content, status } : text),
                        } };
                    });
                    let streamed = "";
                    const answer = await requestImageQuestion(
                        generationConfig,
                        buildNodeResponseMessages({ ...context, prompt }),
                        (text) => {
                            if (controller.signal.aborted || options.taskId && !task.canApply(options.taskId, node.id, controller.signal)) return;
                            streamed = text;
                            setGenerationNodes(updateText(text, NODE_STATUS_LOADING));
                        },
                        options,
                    );
                    applyResult(node.id, "text", controller.signal, updateText(answer || streamed, NODE_STATUS_SUCCESS), options.taskId);
                    return;
                }
                if (node.type === CanvasNodeType.Video) {
                    await completeVideoNodeTask(node.id, webVideoSubmissionId, generationConfig, prompt, retryImages, controller.signal, () => { resultAccepted = true; }, {
                        size: generationConfig.size,
                        seconds: generationConfig.videoSeconds,
                        vquality: generationConfig.vquality,
                        generateAudio: generationConfig.videoGenerateAudio,
                        watermark: generationConfig.videoWatermark,
                        videoMode: generationConfig.videoMode,
                    }, saved?.videos ?? context?.referenceVideos ?? [], saved?.audios ?? context?.referenceAudios ?? []);
                    return;
                }
                if (node.type === CanvasNodeType.Audio) {
                    await completeAudioNodeTask(node.id, node.id, generationConfig, prompt, controller.signal, () => { resultAccepted = true; });
                    return;
                }

                const retryVideos = saved?.videos ?? context?.referenceVideos ?? [];
                const generationMetadata = buildImageGenerationMetadata(useReferenceImages ? "edit" : "generation", generationConfig, 1, retryImages, retryVideos);
                const generation = { generationType: useReferenceImages ? "edit" as const : "generation" as const, prompt, model: generationConfig.model,
                    size: generationConfig.size, quality: generationConfig.quality, background: generationConfig.background,
                    systemPrompt: generationConfig.systemPrompt, references: generationMetadata.references || [] };
                setGenerationNodes((nodes) => nodes.map((item) => item.id === node.id ? { ...item, metadata: { ...item.metadata,
                    images: item.metadata?.images?.map((image) => image.id === imageId ? { ...image, generation } : image),
                } } : item));
                const options = {
                    ...task.options(node.id, node.id, controller.signal, imageId),
                    savedSystemPrompt: hasSavedImageMetadata ? savedImageMetadata?.systemPrompt : undefined,
                    referenceVideos: retryVideos,
                };
                const images = useReferenceImages
                    ? await requestEdit(generationConfig, prompt, retryImages, options)
                    : await requestGeneration(generationConfig, prompt, options);
                const applied = await applyImageResults({
                    nodeId: node.id, slotId: imageId, signal: controller.signal, taskId: options.taskId, write, retry: true, generation,
                }, images.map((image) => image.dataUrl), () => { resultAccepted = true; });
                if (!applied) throw new PluginError("PLUGIN_INACTIVE");
            } catch (error) {
                if (webVideoSubmissionId) {
                    releaseWebSubmission(node.id, webVideoSubmissionId, error);
                    throw error;
                }
                if (resultAccepted || controller.signal.aborted || isGenerationCanceled(error)) throw error;
                const errorDetails = generationErrorMessage(error);
                setGenerationNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id
                            ? {
                                  ...item,
                                  metadata: {
                                      ...item.metadata,
                                      status: item.metadata?.storageKey || item.metadata?.content ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR,
                                      errorDetails: item.metadata?.storageKey || item.metadata?.content ? undefined : errorDetails,
                                      webImageWrites: undefined,
                                      images: item.metadata?.images?.map((image) => (image.id === imageId ? failImageResult(image, errorDetails) : image)),
                                  },
                              }
                            : item,
                    ),
                );
                throw error;
            } finally {
                if (finishGenerationRequest(node.id, controller)) setRunningNodeId((current) => current === node.id ? null : current);
            }
        },
        [applyImageResults, completeAudioNodeTask, completeVideoNodeTask, effectiveConfig, finishGenerationRequest, handleGenerateNode, isAiConfigReady, openConfigDialog, pollVideoNodeTask, startGenerationRequest],
    );


    const generateImageFromTextNode = useCallback(
        (node: CanvasNodeData, context: CommandContext) => {
            const prompt = readNodeResource(node, "execute", context.scope)?.text;
            if (!prompt) {
                toast.warning("文本节点为空，无法生图", workbenchMessageOptions.warning);
                throw new PluginError("PLUGIN_OPERATION_FAILED");
            }
            const imageNode = createCanvasNode(CanvasNodeType.Image, {
                x: node.position.x + node.width + 96 + getNodeSpec(CanvasNodeType.Image).width / 2,
                y: node.position.y + node.height / 2,
            });
            const snapshot = commitHostTransaction(context.canvas!, [
                { type: "add_node", node: placeNodes([imageNode], imageNode.id)[0] },
                { type: "connect_nodes", connection: { id: nanoid(), fromNodeId: node.id, toNodeId: imageNode.id } },
            ], { selection: { nodeIds: [imageNode.id], connectionId: null } });
            setDialogNodeId(imageNode.id);
            return snapshot;
        },
        [setDialogNodeId, placeNodes],
    );

    const saveNodeAsset = useCallback(
        async (node: CanvasNodeData, context: CommandContext, slotId?: string) => {
            const images = node.metadata?.images;
            const image = images?.find(item => item.id === (slotId ?? node.metadata?.primaryImageId)) ?? (!slotId ? images?.[0] : undefined);
            if (image?.pack) {
                if (await archiveImagePack(session.projectId, node, image)) toast.success("图片包已存入我的资产", workbenchMessageOptions.success);
                else if (image.pack.images.some(file => file.status !== "success")) throw new PluginError("PLUGIN_IMAGE_PACK_INCOMPLETE");
                return;
            }
            const resource = readNodeResource(node, "execute", context.scope, slotId);
            if (resource?.kind === "text") {
                const content = resource.text;
                if (!content) throw new PluginError("PLUGIN_OPERATION_FAILED");
                addAsset({ kind: "text", title: node.metadata?.prompt?.slice(0, 24) || "画布文本", coverUrl: "", source: "Canvas", data: { content }, metadata: { source: "canvas", nodeId: node.id } });
                toast.success("已加入我的资产", workbenchMessageOptions.success);
                return;
            }
            if (resource?.kind === "video") {
                if (!(resource.storageKey || resource.url)) throw new PluginError("PLUGIN_OPERATION_FAILED");
                addAsset({
                    kind: "video",
                    title: node.metadata?.prompt?.slice(0, 24) || "画布视频",
                    coverUrl: "",
                    source: "Canvas",
                    data: { url: resource.url, storageKey: resource.storageKey, width: node.width, height: node.height, bytes: node.metadata?.bytes || 0, mimeType: node.metadata?.mimeType || "video/mp4" },
                    metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
                });
                toast.success("已加入我的资产", workbenchMessageOptions.success);
                return;
            }
            if (resource?.kind !== "image" || !(resource.storageKey || resource.url)) throw new PluginError("PLUGIN_OPERATION_FAILED");
            const metadata = slotId === undefined ? node.metadata : node.metadata?.images?.find(image => image.id === slotId);
            const prompt = slotId === undefined ? node.metadata?.prompt : node.metadata?.images?.find(image => image.id === slotId)?.generation?.prompt;
            addAsset({
                kind: "image",
                title: prompt?.slice(0, 24) || "画布图片",
                coverUrl: "",
                source: "Canvas",
                data: {
                    dataUrl: resource.url,
                    storageKey: resource.storageKey,
                    width: metadata?.naturalWidth || node.width,
                    height: metadata?.naturalHeight || node.height,
                    bytes: metadata?.bytes || (resource.url ? getDataUrlByteSize(resource.url) : 0),
                    mimeType: metadata?.mimeType || "image/png",
                },
                metadata: { source: "canvas", nodeId: node.id, prompt },
            });
            toast.success("已加入我的资产", workbenchMessageOptions.success);
        },
        [addAsset, session],
    );

    const handlers = useRef({ handleGenerateNode, handleRetryNode, generateImageFromTextNode, saveNodeAsset, stopGenerationByRunningId, pollVideoNodeTask, effectiveConfig, applyImageResults });
    useLayoutEffect(() => { handlers.current = { handleGenerateNode, handleRetryNode, generateImageFromTextNode, saveNodeAsset, stopGenerationByRunningId, pollVideoNodeTask, effectiveConfig, applyImageResults }; });
    useLayoutEffect(() => bindGenerator(session, {
        command: nodeGenerate, title: "生成节点内容",
        enabled: ({ nodeId }) => !session.signal.aborted && session.getSnapshot().nodes.some(n => n.id === nodeId && n.type !== CanvasNodeType.Group),
        run: async ({ nodeId, mode, prompt }, context) => {
            await handlers.current.handleGenerateNode(nodeId, mode, prompt, context);
            return context.canvas!.getSnapshot();
        },
    }), [session]);
    useLayoutEffect(() => {
        if (!foreground) return;
        const getNode = (nodeId: string, context: CommandContext) => {
            context.signal.throwIfAborted();
            if (session.signal.aborted || context.canvas?.projectId !== session.projectId) throw new PluginError("PLUGIN_PROJECT_CHANGED");
            const node = session.getSnapshot().nodes.find((node) => node.id === nodeId);
            if (!node) throw new PluginError("PLUGIN_NOT_FOUND");
            return node;
        };
        const contributions: PluginCommand<any, any>[] = [
            { command: nodeRetry, title: "重试节点生成", enabled: ({ nodeId, slotId }, context) => {
                const node = getNode(nodeId, context);
                return node.type !== CanvasNodeType.Group && !hasUpscaleJob(session, nodeId) && !generationRequestsRef.current.has(nodeId) && (node.metadata?.videoTrim ? true : slotId === undefined || Boolean(node.metadata?.images?.some((image) => image.id === slotId)));
            }, run: async ({ nodeId, slotId }, context) => {
                await handlers.current.handleRetryNode(getNode(nodeId, context), context, slotId);
                return context.canvas!.getSnapshot();
            } },
            { command: nodeStop, title: "停止节点生成", enabled: ({ nodeId }) => hasUpscaleJob(session, nodeId) || Boolean(useVideoTrimJobStore.getState().jobs[nodeId]) || [...generationRequestsRef.current.values()].some((request) => !request.controller.signal.aborted && [request.targetNodeId, request.originNodeId, request.runningNodeId].includes(nodeId)), run: async ({ nodeId, confirm }, context) => {
                getNode(nodeId, context);
                if (cancelUpscale(session, nodeId)) return;
                if (useVideoTrimJobStore.getState().jobs[nodeId]) {
                    cancelVideoTrimJob(session, nodeId);
                    return;
                }
                if (confirm) await confirmNodeStop(presentStop, context.signal, generationRequestsRef.current, nodeId, (original) => handlers.current.stopGenerationByRunningId(nodeId, original));
                else await handlers.current.stopGenerationByRunningId(nodeId);
            } },
            { command: nodeOpenPanel, title: "打开节点面板", run: ({ nodeId }, context) => { getNode(nodeId, context); setDialogNodeId(nodeId); } },
            { command: nodeSetTextContent, title: "编辑文本内容", enabled: ({ nodeId }, context) => getNode(nodeId, context).type === CanvasNodeType.Text, run: ({ nodeId, content }, context) => {
                return setTextNodeContent(getNode(nodeId, context), content, (ops) => commitHostTransaction(context.canvas!, ops), generationRequestsRef.current);
            } },
        ];
        const disposers = contributions.map((value) => builtinPlugin.extensions.contribute(commands, { id: value.command.id, value: {
            ...value, enabled: (input, context) => context.canvas?.projectId === session.projectId && !session.signal.aborted && session.getSnapshot().nodes.some((node) => node.id === input.nodeId) && (value.enabled?.(input, context) ?? true),
        } }));
        disposers.push(bindHostActions(session, {
            ...createImageEditCommands({ session, getConfig: () => handlers.current.effectiveConfig, startGenerationRequest, finishGenerationRequest, task, applyImageResults: (...args) => handlers.current.applyImageResults(...args), setRunningNodeId, placeNodes }),
            nodeCreateImageFromText: ({ nodeId }, context) => handlers.current.generateImageFromTextNode(getNode(nodeId, context), context),
            nodeSaveAsset: ({ nodeId, slotId }, context) => handlers.current.saveNodeAsset(getNode(nodeId, context), context, slotId),
            nodeUploadReferences: ({ nodeId, files }, context) => uploadCanvasReferences(nodeId, files, context),
            nodeSelectReferences: ({ nodeId }, context) => {
                getNode(nodeId, context);
                context.canvas!.setSelection({ nodeIds: [nodeId], connectionId: null });
                setReferencePickerNodeId(nodeId);
                setDialogNodeId(null);
            },
            nodeTogglePanel: ({ nodeId }, context) => { getNode(nodeId, context); setDialogNodeId((current) => current === nodeId ? null : nodeId); },
        }));
        return () => { for (const dispose of disposers) dispose(); };
    }, [session, foreground, placeNodes, setDialogNodeId, setReferencePickerNodeId, presentStop]);

    const isGenerating = useCallback((nodeId: string) => runningNodeId === nodeId || hasUpscaleJob(session, nodeId) || Boolean(useVideoTrimJobStore.getState().jobs[nodeId]) || Boolean(generationRequestsRef.current.get(nodeId) && !generationRequestsRef.current.get(nodeId)!.controller.signal.aborted), [runningNodeId, session]);
    return { stopConfirmation: stopConfirmations[0], runningNodeId, setRunningNodeId, isGenerating, startGenerationRequest, finishGenerationRequest, generationRequestsRef, setGenerationNodes, applyImageResult, task };
}
