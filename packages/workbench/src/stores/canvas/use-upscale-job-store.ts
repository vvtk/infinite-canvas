import { create } from "zustand";
import { nanoid } from "nanoid";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";
import { STANDARD_NODE_SIZE } from "@infinite-canvas/shared/canvas/schema/node-specs";
import { modelScale, runUpscale, type Progress, type Report } from "@infinite-canvas/video-runtime/upscale";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import { canvasMediaReferences, imageMetadata, mediaOutputPosition, videoMetadata } from "@workbench/lib/canvas/canvas-node-factory";
import { resolveUpscaleSize, upscaleImage, upscaleTargets } from "@workbench/lib/canvas/canvas-image-data";
import { recordUpscaleSpeed, upscaleWork } from "@workbench/lib/canvas/upscale-estimate";
import { canvasBinding } from "@workbench/lib/plugins/runtime";
import { readNodeResource } from "@workbench/lib/canvas/node-registry";
import { prepareImage } from "@workbench/lib/canvas/canvas-session-media";
import { registerCanvasNodeAsset } from "@workbench/lib/canvas/register-canvas-asset";
import { readMediaBlob, uploadMediaFile } from "@workbench/services/file-storage";
import { readImageBlob } from "@workbench/services/image-storage";

type Recipe = NonNullable<CanvasNodeMetadata["upscale"]>;
type Job = {
    session: CanvasSession;
    nodeId: string;
    controller: AbortController;
    serial: boolean;
    started?: boolean;
    run: () => Promise<void>;
};
type JobDisplay = Progress & { ahead?: number; remaining?: number };
const queue: Job[] = [];
export const useUpscaleJobStore = create<{ jobs: Record<string, JobDisplay> }>(() => ({ jobs: {} }));

function display(id: string, patch?: JobDisplay) {
    useUpscaleJobStore.setState(({ jobs }) => {
        const next = { ...jobs };
        if (patch) next[id] = { ...jobs[id], ...patch };
        else delete next[id];
        return { jobs: next };
    });
}

function lookup(session: CanvasSession, id: string) {
    return queue.find(job => job.session === session && job.nodeId === id);
}

export function hasUpscaleJob(session: CanvasSession, id: string) {
    return Boolean(lookup(session, id));
}

export function cancelUpscale(session: CanvasSession, id: string) {
    const job = lookup(session, id);
    job?.controller.abort(new Error("已取消，可重试"));
    return Boolean(job);
}

function schedule() {
    let ahead = 0;
    for (const job of queue) {
        if (job.serial && ahead++ > 0) {
            display(job.nodeId, { phase: "排队中", ahead: ahead - 1 });
        } else if (!job.started) {
            job.started = true;
            display(job.nodeId, { phase: "读取素材", ahead: 0 });
            void job.run();
        }
    }
}

function patchNode(session: CanvasSession, id: string, patch: CanvasNodeMetadata) {
    session.updateDocument(graph => ({ ...graph, nodes: graph.nodes.map(node => node.id === id
        ? { ...node, metadata: { ...node.metadata, ...patch } } : node) }), { source: { kind: "system", id: "upscale" }, history: false });
}

export function startUpscale(session: CanvasSession, recipe: Recipe) {
    const { nodes } = session.getSnapshot();
    const source = nodes.find(node => node.id === recipe.sourceId);
    const resource = source && readNodeResource(source, "execute", canvasBinding(session), recipe.slotId);
    const target = upscaleTargets.find(item => item.value === recipe.targetLongEdge);
    if (!source || !resource || (resource.kind !== "image" && resource.kind !== "video") || source.type !== resource.kind || !target || Math.max(recipe.width, recipe.height) >= target.value) throw new Error("请重新选择有效的素材和放大尺寸");
    const references = canvasMediaReferences(resource.kind, [resource]);
    if (!references.length) throw new Error("原素材不可用");
    const prompt = recipe.slotId ? source.metadata?.images?.find(slot => slot.id === recipe.slotId)?.generation?.prompt : source.metadata?.prompt;
    const node: CanvasNodeData = {
        id: nanoid(), type: source.type, ...STANDARD_NODE_SIZE,
        title: `${recipe.mode === "ai" ? "AI 超分" : "放大"} · ${target.label}`,
        position: mediaOutputPosition(nodes, source),
        metadata: { status: "loading", keepMediaFrame: true, upscale: recipe, references, prompt },
    };
    session.transact([
        { type: "add_node", node },
        { type: "connect_nodes", connection: { id: nanoid(), fromNodeId: source.id, toNodeId: node.id } },
    ], { source: { kind: "ui" }, selection: { nodeIds: [node.id], connectionId: null } });
    enqueue(session, node);
}

export function retryUpscale(session: CanvasSession, node: CanvasNodeData) {
    if (hasUpscaleJob(session, node.id) || !node.metadata?.upscale) return;
    patchNode(session, node.id, { status: "loading", errorDetails: undefined });
    enqueue(session, node);
}

function enqueue(session: CanvasSession, node: CanvasNodeData) {
    const recipe = node.metadata!.upscale!;
    const ref = node.metadata!.references?.[0];
    const id = node.id;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, session.signal]);
    const serial = recipe.mode === "ai" || node.type === CanvasNodeType.Video;
    const job: Job = { session, nodeId: id, controller, serial, run };
    let started: number | undefined;
    let backend: Progress["backend"];
    const report: Report = event => {
        if (signal.aborted) return;
        if (event.backend) backend = event.backend;
        const fraction = event.progress;
        if (fraction !== undefined) started ??= performance.now();
        const remaining = fraction && fraction < 1 && started !== undefined
            ? (performance.now() - started) / 1000 * (1 - fraction) / fraction : undefined;
        display(id, { ...event, remaining });
    };
    const current = () => session.getViewSnapshot()?.nodes.find(item => item.id === id);
    const pending = () => {
        const item = current();
        return item?.type === node.type && item.metadata?.upscale?.sourceId === recipe.sourceId && item.metadata.status === "loading" && !item.metadata.storageKey && !item.metadata.content;
    };
    function check() {
        if (signal.aborted) return;
        const source = session.getSnapshot().nodes.find(item => item.id === recipe.sourceId);
        const resource = source && readNodeResource(source, "render", canvasBinding(session), recipe.slotId);
        if (!pending() || !ref || resource?.kind !== ref.kind || ("storageKey" in ref ? ref.storageKey !== resource.storageKey : ref.url !== resource.url)) {
            controller.abort(new Error("原素材已变化，请重新选择素材"));
        }
    }
    const unsubscribe = session.on("document.committed", check);
    function finish(error?: unknown) {
        if (!queue.includes(job)) return;
        unsubscribe();
        signal.removeEventListener("abort", aborted);
        queue.splice(queue.indexOf(job), 1);
        display(id);
        try {
            if (error && pending()) patchNode(session, id, { status: "error", errorDetails: error instanceof Error ? error.message : "放大失败，可重试" });
        } finally { schedule(); }
    }
    function aborted() { finish(signal.reason); }
    async function run() {
        try {
            signal.throwIfAborted();
            if (!ref || ref.kind !== node.type || (ref.kind !== "image" && ref.kind !== "video")) throw new Error("缺少原始素材");
            const resource = { storageKey: "storageKey" in ref ? ref.storageKey : undefined, url: "url" in ref ? ref.url : undefined };
            const video = ref.kind === "video";
            const ai = recipe.mode === "ai";
            const output = resolveUpscaleSize(recipe.width, recipe.height, recipe.targetLongEdge, video);
            const scale = modelScale(recipe.targetLongEdge / Math.max(recipe.width, recipe.height));
            let elapsed = 0;
            let blob: Blob;
            if (video || ai) {
                const read = video ? readMediaBlob : readImageBlob;
                const input = await read(resource.storageKey, resource.url, { signal });
                blob = await runUpscale({ video, ai, blob: input, source: recipe, output, scale }, signal, report);
                if (started !== undefined) elapsed = (performance.now() - started) / 1000;
            } else blob = await upscaleImage(resource, recipe, signal);
            signal.throwIfAborted();
            report({ phase: "保存中" });
            const metadata = video ? videoMetadata(await uploadMediaFile(blob, "media", signal)) : imageMetadata(await prepareImage(blob, signal));
            if (metadata.naturalWidth !== output.width || metadata.naturalHeight !== output.height) throw new Error("无法验证目标分辨率，请检查设备的编解码支持");
            signal.throwIfAborted();
            check();
            signal.throwIfAborted();
            unsubscribe();
            patchNode(session, id, { ...metadata, errorDetails: undefined });
            try { await session.flush(); }
            catch (error) {
                if (metadata.storageKey && current()?.metadata?.storageKey === metadata.storageKey) {
                    patchNode(session, id, { ...metadata, storageKey: undefined, status: "error", errorDetails: "画布保存失败，请检查存储空间后重试" });
                }
                throw error;
            }
            if (elapsed) {
                const work = upscaleWork(recipe, recipe.targetLongEdge, ai, video, recipe.duration);
                void recordUpscaleSpeed(work, backend, elapsed).catch(() => {});
            }
            const saved = current();
            if (saved && !session.tutorial && saved.metadata?.storageKey === metadata.storageKey) void registerCanvasNodeAsset(session.projectId, saved, node.title);
            finish();
        } catch (error) { finish(error); }
    }
    queue.push(job);
    signal.addEventListener("abort", aborted, { once: true });
    check();
    schedule();
}
