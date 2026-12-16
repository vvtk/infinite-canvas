import { nanoid } from "nanoid";
import { z } from "zod";
import { canvasNodeSchema, nodeMetadataSchema, canvasGraphSchema, CanvasNodeType, type CanvasGraph, type CanvasNodeData, type Position } from "@infinite-canvas/shared/canvas/schema/canvas";
import { prepareImage } from "./canvas-session-media";
import { uploadMediaFile } from "@workbench/services/file-storage";

export const WORKFLOW_DRAG_TYPE = "application/x-infinite-canvas-workflow";
const capability = z.enum(["text", "image", "video", "audio"]);
const modelBinding = z.object({ name: z.string().min(1), capability });
const workflowSchema = z.object({
    version: z.literal(1),
    nodes: z.array(canvasNodeSchema.extend({ metadata: nodeMetadataSchema.omit({ references: true }).extend({ references: z.array(z.string()).optional(), generationMode: capability.optional() }).optional() })).min(1),
    connections: canvasGraphSchema.shape.connections,
    models: z.record(modelBinding),
    media: z.array(z.object({ mediaId: z.string().min(1), mimeType: z.string().regex(/^(image|video|audio)\//), bytes: z.number().int().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/) })),
});
export type TutorialWorkflow = z.infer<typeof workflowSchema>;
export type WorkflowLocalMedia = { storageKey: string; url?: string; kind: "image" | "video" | "audio" };
export type WorkflowModelResolver = (binding: z.infer<typeof modelBinding>) => string;
export const workflowMediaUrl = (id: string) => `/api/library/media/${encodeURIComponent(id)}`;
export const workflowMediaKey = (id: string) => `workflow:${id}`;

/** 教程副本没有存活任务；已完成原件与单图快照保留。 */
export function resetWorkflowDraftNodes(nodes: CanvasNodeData[]): CanvasNodeData[] {
    return nodes.map((node) => {
        if (!node.metadata) return node;
        const { tasks: _tasks, webImageWrites: _imageWrites, webVideoTask: _webTask, webVideoSubmissionId: _submission, mediaRegenerate: _mediaRun, textReplaceIds: _textRun, imageReplaceIds: _imageRun, errorDetails: _error, ...metadata } = node.metadata;
        const media = node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio;
        return { ...node, metadata: { ...metadata, status: (media ? metadata.storageKey || metadata.content : metadata.content) ? "success" : "idle",
            images: metadata.images?.map(({ errorDetails: _error, ...image }) => ({ ...image, status: image.storageKey || image.content ? "success" : "idle" })),
            texts: metadata.texts?.map(({ errorDetails: _error, ...text }) => ({ ...text, status: text.content ? "success" : "idle" })),
        } };
    });
}

/** 旧云教程显式转换到 v1；原件映射缺失时拒绝，不保留公共键或活动任务。 */
export function instantiateWorkflow(input: unknown, media: ReadonlyMap<string, WorkflowLocalMedia>, model: WorkflowModelResolver, center: Position, newId = nanoid): CanvasGraph {
    const flow = workflowSchema.parse(input);
    const ids = new Map(flow.nodes.map((node) => [node.id, newId()]));
    if (ids.size !== flow.nodes.length || new Set(flow.connections.map((edge) => edge.id)).size !== flow.connections.length || flow.connections.some((edge) => !ids.has(edge.fromNodeId) || !ids.has(edge.toNodeId))) throw new Error("流程节点或连线无效");
    if (Object.keys(flow.models).some((id) => !ids.has(id))) throw new Error("流程模型绑定无效");
    const bounds = flow.nodes.reduce((box, node) => ({ left: Math.min(box.left, node.position.x), top: Math.min(box.top, node.position.y), right: Math.max(box.right, node.position.x + node.width), bottom: Math.max(box.bottom, node.position.y + node.height) }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
    const local = (value: string) => {
        const item = media.get(value);
        if (!item) throw new Error("流程素材尚未准备完成");
        return item;
    };
    const nodes = flow.nodes.map((source): CanvasNodeData => {
        const node: CanvasNodeData = { ...structuredClone(source), id: ids.get(source.id)!, metadata: undefined };
        const value = source.metadata;
        const { references, ...metadata } = structuredClone(value ?? {});
        node.metadata = metadata;
        if (source.type === "config") node.type = value?.generationMode || CanvasNodeType.Image;
        if (!Object.values(CanvasNodeType).includes(node.type as CanvasNodeType)) throw new Error("教程包含尚不支持的插件节点");
        node.position = { x: node.position.x + center.x - (bounds.left + bounds.right) / 2, y: node.position.y + center.y - (bounds.top + bounds.bottom) / 2 };
        if (metadata.groupId) {
            if (flow.nodes.find((node) => node.id === metadata.groupId)?.type !== CanvasNodeType.Group) throw new Error("教程分组引用无效");
            metadata.groupId = ids.get(metadata.groupId);
        }
        for (const key of ["imageOutputNodeId", "imageGenerationSourceId"] as const) if (metadata[key]) metadata[key] = ids.get(metadata[key]);
        for (const key of ["prompt", "composerContent"] as const) metadata[key] = metadata[key]?.replace(/@\[node:([^\]]+)\]/g, (_, id: string) => {
            if (!ids.has(id)) throw new Error("教程提示词引用无效");
            return `@[node:${ids.get(id)}]`;
        });
        if (["image", "video", "audio"].includes(source.type) && (metadata.content || metadata.storageKey)) {
            const item = local(metadata.content || metadata.storageKey!);
            if (item.kind !== source.type) throw new Error("教程素材类型不匹配");
            metadata.content = item.url || "";
            metadata.storageKey = item.storageKey;
        }
        const mediaIds = new Map(metadata.mediaResults?.map((result) => [result.id, newId()]));
        metadata.mediaResults = metadata.mediaResults?.map((result) => {
            const item = local(result.content || result.storageKey || "");
            if (item.kind !== source.type || (item.kind !== "audio" && item.kind !== "video")) throw new Error("教程素材类型不匹配");
            return { ...result, id: mediaIds.get(result.id)!, content: item.url || "", storageKey: item.storageKey };
        });
        if (metadata.primaryMediaId) metadata.primaryMediaId = mediaIds.get(metadata.primaryMediaId);
        const imageIds = new Map(metadata.images?.map((image) => [image.id, newId()]));
        metadata.images = metadata.images?.map((image) => {
            const item = image.content || image.storageKey ? local(image.content || image.storageKey!) : undefined;
            if (item && item.kind !== "image") throw new Error("教程图片类型不匹配");
            if (image.generation) image.generation.references = image.generation.references.map((ref) => {
                const saved = local("storageKey" in ref ? ref.storageKey : ref.url);
                return { kind: saved.kind, storageKey: saved.storageKey };
            });
            return { ...image, id: imageIds.get(image.id)!, ...(item ? { content: item.url || "", storageKey: item.storageKey } : {}) };
        });
        if (metadata.primaryImageId) metadata.primaryImageId = imageIds.get(metadata.primaryImageId);
        const textIds = new Map(metadata.texts?.map((text) => [text.id, newId()]));
        metadata.texts = metadata.texts?.map((text) => ({ ...text, id: textIds.get(text.id)! }));
        if (metadata.primaryTextId) metadata.primaryTextId = textIds.get(metadata.primaryTextId);
        metadata.references = references?.map((ref) => { const item = local(ref); return { kind: item.kind, storageKey: item.storageKey }; });
        const binding = flow.models[source.id];
        if (binding) {
            metadata.model = model(binding);
            if (!metadata.model) throw new Error("请先选择教程使用的模型");
            for (const image of metadata.images ?? []) if (image.generation) image.generation.model = metadata.model;
        } else delete metadata.model;
        return node;
    });
    const graph = { nodes: resetWorkflowDraftNodes(nodes), connections: flow.connections.map((edge) => ({ ...edge, id: newId(), fromNodeId: ids.get(edge.fromNodeId)!, toNodeId: ids.get(edge.toNodeId)!, excludedNodeIds: edge.excludedNodeIds?.map(id => ids.get(id) ?? id) })) };
    return canvasGraphSchema.parse(graph);
}

/** 云适配器只提供原件；校验清单后另存私人原件，完成后才返回可写入的图。 */
export async function prepareTutorialWorkflow(input: unknown, read: (file: TutorialWorkflow["media"][number], signal: AbortSignal) => Promise<Blob>, model: WorkflowModelResolver, center: Position, signal: AbortSignal): Promise<CanvasGraph> {
    const flow = workflowSchema.parse(input);
    const media = new Map<string, WorkflowLocalMedia>();
    if (new Set(flow.media.map((item) => item.mediaId)).size !== flow.media.length) throw new Error("教程素材清单重复");
    for (const file of flow.media) {
        signal.throwIfAborted();
        const blob = await read(file, signal);
        signal.throwIfAborted();
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())), (byte) => byte.toString(16).padStart(2, "0")).join("");
        if (blob.size !== file.bytes || digest !== file.sha256 || blob.type && blob.type !== file.mimeType) throw new Error("教程素材校验失败");
        const original = blob.type ? blob : new Blob([blob], { type: file.mimeType });
        const kind = file.mimeType.split("/")[0] as WorkflowLocalMedia["kind"];
        const saved = kind === "image" ? await prepareImage(original, signal) : await uploadMediaFile(original, kind, signal);
        if (!saved.storageKey) throw new Error("教程素材未保存");
        const item = { storageKey: saved.storageKey, kind };
        media.set(workflowMediaUrl(file.mediaId), item);
        media.set(workflowMediaKey(file.mediaId), item);
    }
    signal.throwIfAborted();
    return instantiateWorkflow(flow, media, model, center);
}
