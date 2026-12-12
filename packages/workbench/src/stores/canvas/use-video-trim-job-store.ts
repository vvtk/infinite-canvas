import { create } from "zustand";
import { nanoid } from "nanoid";
import type { CanvasNodeResource } from "@infinite-canvas/plugin-sdk";
import { CanvasNodeType, type CanvasMediaReference, type CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import { STANDARD_NODE_SIZE } from "@infinite-canvas/shared/canvas/schema/node-specs";
import { PluginError } from "@infinite-canvas/shared/plugins";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import { readMediaBlob, uploadMediaFile } from "@workbench/services/file-storage";
import { videoMetadata } from "@workbench/lib/canvas/canvas-node-factory";

type Resource = CanvasNodeResource & { signal?: AbortSignal; contributionId?: string };
type JobPhase = "创建中" | "编码视频" | "保存中" | "已中断" | "已取消" | "失败";
export type VideoTrimJob = {
    sessionId: string;
    nodeId: string;
    sourceNodeId?: string;
    start: number;
    end: number;
    phase: JobPhase;
    progress: number;
    controller: AbortController;
    output?: Blob;
    error?: string;
};

type JobState = {
    jobs: Record<string, VideoTrimJob>;
    setJob: (job: VideoTrimJob) => void;
    patchJob: (nodeId: string, patch: Partial<VideoTrimJob>) => void;
    removeJob: (nodeId: string) => void;
};

export const useVideoTrimJobStore = create<JobState>((set) => ({
    jobs: {},
    setJob: (job) => set((state) => ({ jobs: { ...state.jobs, [job.nodeId]: job } })),
    patchJob: (nodeId, patch) => set((state) => {
        const current = state.jobs[nodeId];
        return current ? { jobs: { ...state.jobs, [nodeId]: { ...current, ...patch } } } : state;
    }),
    removeJob: (nodeId) => set((state) => {
        const jobs = { ...state.jobs };
        delete jobs[nodeId];
        return { jobs };
    }),
}));

function sourceReference(source: Resource): CanvasMediaReference {
    if (source.storageKey) return { kind: "video", storageKey: source.storageKey };
    if (source.url) return { kind: "video", url: source.url };
    throw new PluginError("PLUGIN_NOT_FOUND");
}

function outputPosition(session: CanvasSession, sourceNode: CanvasNodeData) {
    const graph = session.getSnapshot();
    const x = sourceNode.position.x + sourceNode.width + 96;
    let y = sourceNode.position.y;
    while (graph.nodes.some((node) => node.id !== sourceNode.id && node.position.x < x + STANDARD_NODE_SIZE.width && node.position.x + node.width > x && node.position.y < y + STANDARD_NODE_SIZE.height && node.position.y + node.height > y)) y += STANDARD_NODE_SIZE.height + 24;
    return { x, y };
}

function updateNode(session: CanvasSession, nodeId: string, patch: Record<string, unknown>) {
    if (session.signal.aborted || !session.getSnapshot().nodes.some((node) => node.id === nodeId)) return false;
    session.updateDocument((graph) => ({ ...graph, nodes: graph.nodes.map((node) => node.id === nodeId ? { ...node, metadata: { ...node.metadata, ...patch } } : node) }), { source: { kind: "system", id: "video-trim" }, history: false });
    return true;
}

async function saveOutput(session: CanvasSession, job: VideoTrimJob, output: Blob) {
    const uploaded = await uploadMediaFile(output, "media", job.controller.signal);
    job.controller.signal.throwIfAborted();
    const accepted = updateNode(session, job.nodeId, {
        ...videoMetadata(uploaded),
        status: "success",
        errorDetails: undefined,
        keepMediaFrame: true,
        videoTrim: { start: job.start, end: job.end },
    });
    if (!accepted) throw new PluginError("PLUGIN_NOT_FOUND");
    await session.flush();
}

function errorText(error: unknown) {
    return error instanceof Error && error.message ? error.message : "视频裁剪失败，请重试";
}

async function runJob(session: CanvasSession, job: VideoTrimJob, sourceBlob: Blob) {
    try {
        const [{ editCanvasVideo }, { videoEncoderAssets }] = await Promise.all([
            import("@infinite-canvas/video-runtime/engine"),
            import("@infinite-canvas/video-runtime/assets"),
        ]);
        job.controller.signal.throwIfAborted();
        useVideoTrimJobStore.getState().patchJob(job.nodeId, { phase: "编码视频", progress: 0 });
        const output = await editCanvasVideo({ kind: "trim", source: sourceBlob, start: job.start, end: job.end }, job.controller.signal, (phase) => {
            if (phase === "loading") useVideoTrimJobStore.getState().patchJob(job.nodeId, { phase: "编码视频", progress: 0.05 });
            else useVideoTrimJobStore.getState().patchJob(job.nodeId, { phase: "编码视频", progress: 0.5 });
        }, videoEncoderAssets);
        job.output = output;
        useVideoTrimJobStore.getState().patchJob(job.nodeId, { phase: "保存中", progress: 0.9, output });
        await saveOutput(session, job, output);
        useVideoTrimJobStore.getState().removeJob(job.nodeId);
    } catch (error) {
        const current = useVideoTrimJobStore.getState().jobs[job.nodeId];
        if (current?.controller !== job.controller) return;
        if (job.controller.signal.aborted && !job.error) return;
        const message = job.error || errorText(error);
        try { updateNode(session, job.nodeId, { status: "error", errorDetails: message }); } catch { /* session closed */ }
        useVideoTrimJobStore.getState().patchJob(job.nodeId, { phase: job.controller.signal.aborted ? "已取消" : "失败", error: message });
    }
}

export function startVideoTrimJob(input: { session: CanvasSession; sourceNode: CanvasNodeData; source: Resource; sourceBlob: Blob; start: number; end: number }) {
    const { session, sourceNode, source, sourceBlob, start, end } = input;
    if (!(end > start) || start < 0) throw new PluginError("PLUGIN_OPERATION_FAILED");
    const reference = sourceReference(source);
    const nodeId = nanoid();
    const position = outputPosition(session, sourceNode);
    const node: CanvasNodeData = {
        id: nodeId,
        type: CanvasNodeType.Video,
        title: `${sourceNode.title || "视频"}_裁剪`,
        position,
        ...STANDARD_NODE_SIZE,
        metadata: { status: "loading", keepMediaFrame: true, references: [reference], videoTrim: { start, end }, errorDetails: undefined },
    };
    session.transact([
        { type: "add_node", node },
        { type: "connect_nodes", connection: { id: nanoid(), fromNodeId: sourceNode.id, toNodeId: nodeId } },
    ], { source: { kind: "ui" }, selection: { nodeIds: [nodeId], connectionId: null } });
    const controller = new AbortController();
    const job: VideoTrimJob = { sessionId: session.id, nodeId, sourceNodeId: sourceNode.id, start, end, phase: "创建中", progress: 0, controller };
    useVideoTrimJobStore.getState().setJob(job);
    const check = () => {
        if (session.signal.aborted || controller.signal.aborted) return;
        const current = session.getSnapshot();
        if (!current.nodes.some((item) => item.id === nodeId) || !current.nodes.some((item) => item.id === sourceNode.id)) cancelVideoTrimJob(session, nodeId, "剪辑任务已中止");
        else if (source.signal?.aborted) cancelVideoTrimJob(session, nodeId, "源视频已失效");
    };
    const unsubscribe = session.subscribe(check);
    controller.signal.addEventListener("abort", () => { unsubscribe(); }, { once: true });
    void runJob(session, job, sourceBlob);
    return nodeId;
}

export function cancelVideoTrimJob(session: CanvasSession, nodeId: string, message = "已取消，可重试") {
    const job = useVideoTrimJobStore.getState().jobs[nodeId];
    if (!job || job.sessionId !== session.id) return false;
    job.error = message;
    job.controller.abort(new PluginError("PLUGIN_OPERATION_FAILED"));
    try { updateNode(session, nodeId, { status: "error", errorDetails: message }); } catch { /* session closed */ }
    useVideoTrimJobStore.getState().patchJob(nodeId, { phase: "已取消", error: message });
    return true;
}

export async function retryVideoTrimJob(session: CanvasSession, node: CanvasNodeData, signal?: AbortSignal) {
    const existing = useVideoTrimJobStore.getState().jobs[node.id];
    if (existing?.output) {
        existing.controller = new AbortController();
        useVideoTrimJobStore.getState().patchJob(node.id, { controller: existing.controller, phase: "保存中", error: undefined });
        await saveOutput(session, existing, existing.output);
        useVideoTrimJobStore.getState().removeJob(node.id);
        return;
    }
    const trim = node.metadata?.videoTrim;
    const reference = node.metadata?.references?.find((item) => item.kind === "video");
    if (!trim || !reference) throw new PluginError("PLUGIN_NOT_FOUND");
    const controller = new AbortController();
    const lifetime = signal ? AbortSignal.any([signal, session.signal, controller.signal]) : AbortSignal.any([session.signal, controller.signal]);
    const sourceBlob = await readMediaBlob("storageKey" in reference ? reference.storageKey : undefined, "url" in reference ? reference.url : undefined, { signal: lifetime });
    updateNode(session, node.id, { status: "loading", errorDetails: undefined });
    const job: VideoTrimJob = { sessionId: session.id, nodeId: node.id, start: trim.start, end: trim.end, phase: "创建中", progress: 0, controller };
    useVideoTrimJobStore.getState().setJob(job);
    void runJob(session, job, sourceBlob);
}

export function reconcileVideoTrimJobs(session: CanvasSession) {
    for (const node of session.getSnapshot().nodes) {
        if (node.type === CanvasNodeType.Video && node.metadata?.videoTrim && node.metadata.status === "loading" && !useVideoTrimJobStore.getState().jobs[node.id]) updateNode(session, node.id, { status: "error", errorDetails: "剪辑任务已中断，可重试" });
    }
}
