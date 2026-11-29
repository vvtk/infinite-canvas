import { prepareImage } from "@workbench/lib/canvas/canvas-session-media";
import { readMediaBlob, uploadMediaFile } from "@workbench/services/file-storage";
import { readImageBlob } from "@workbench/services/image-storage";
import { modelOptionName } from "@workbench/stores/use-config-store";
import { resolveTutorialModel } from "@workbench/services/cloud-library-actions";
import {archiveResourceId, decodeWorkArchive, type WorkArchive} from "@infinite-canvas/shared/work-archive";
import type {CanvasDocument, CanvasGraph, CanvasMediaReference} from "@infinite-canvas/shared/canvas/schema/canvas";
import {adminRequest, uploadPublicFile, type LibraryData, type LibraryItem} from "./admin";
import {assertCloudSession} from "./runtime";
import {parseWorkflowDocument, workflowMetadataKeys} from "./tutorial-workflow-schema";
import {workflowMediaKey, workflowMediaUrl, workflowNodeTypes, type WorkflowCapability, type WorkflowDocument, type WorkflowMedia, type WorkflowMetadata} from "./tutorial-workflow-types";

export function tutorialDataForSave(data: LibraryData): LibraryData {
    const {workflow, workflowSummary: _summary, ...rest} = data;
    if (!data.title.trim()) throw new Error("请输入教程标题");
    if (data.format === "workflow") return {...rest, workflow: parseWorkflowDocument(workflow)};
    if (data.format === "markdown") {
        if (!data.content?.trim()) throw new Error("请输入教程正文");
    } else if (data.format === "link") {
        const href = data.href?.trim() || "";
        if (!/^\/(?!\/)[^\\]*$/.test(href)) {
            let url: URL;
            try { url = new URL(href); } catch { throw new Error("请输入站内路径或 HTTP(S) 教程链接"); }
            if (!["http:", "https:"].includes(url.protocol)) throw new Error("教程链接只支持 HTTP(S)");
        }
        return {...rest, href};
    } else throw new Error("请选择教程形式");
    return rest;
}

export function saveTutorial(data: LibraryData, published: boolean, position: number, item?: Pick<LibraryItem, "id" | "revision"> | null, signal?: AbortSignal) {
    if (!Number.isFinite(position)) throw new Error("排序值必须是有限数字");
    return adminRequest<{id?: string}>(item ? `/tutorials/${encodeURIComponent(item.id)}` : "/tutorials", {
        data: tutorialDataForSave(data), published, position, ...(item ? {revision: item.revision} : {}),
    }, item ? "PATCH" : "POST", signal);
}

/** 读取与画布“导出当前画布”相同的作品包，仅在内存解码，不写入私人工作区。 */
export async function readTutorialArchive(file: File) {
    const archive = decodeWorkArchive(new Uint8Array(await file.arrayBuffer()));
    if (!archive.entries.some(entry => entry.kind === "canvas")) throw new Error("导出包中没有画布");
    return archive;
}

type MediaKind = CanvasMediaReference["kind"];
const mediaKinds = new Set<string>(["image", "video", "audio"]);

type MediaValue = { content?: string; storageKey?: string; mimeType?: string; bytes?: number };

export type WorkflowEditorMedia = WorkflowMedia & { storageKey: string };

/** 为现有画布组件准备本地预览，保存时通过映射复用原公共素材。 */
export async function graphFromWorkflow(input: unknown, signal: AbortSignal, known: WorkflowEditorMedia[] = []) {
    const workflow = parseWorkflowDocument(input);
    const media = new Map<string, WorkflowEditorMedia>();
    const knownById = new Map(known.map(item => [item.mediaId, item]));
    for (const item of workflow.media) {
        signal.throwIfAborted();
        const url = workflowMediaUrl(item.mediaId);
        const saved = knownById.get(item.mediaId);
        if (saved?.sha256 === item.sha256) { media.set(url, saved); continue; }
        const response = await fetch(url, { credentials: "same-origin", cache: "no-store", signal });
        if (!response.ok) throw new Error(`教程媒体下载失败（${response.status}）`);
        const blob = await response.blob();
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())), byte => byte.toString(16).padStart(2, "0")).join("");
        if (blob.size !== item.bytes || digest !== item.sha256 || blob.type && blob.type !== item.mimeType) throw new Error("教程媒体校验失败");
        signal.throwIfAborted();
        const original = blob.type ? blob : new Blob([blob], { type: item.mimeType });
        const local = item.mimeType.startsWith("image/") ? await prepareImage(original, signal) : await uploadMediaFile(original, "tutorial", signal);
        if (!local.storageKey) throw new Error("教程素材未保存到本机");
        media.set(url, { ...item, storageKey: local.storageKey });
    }
    const localMedia = (url?: string) => url && media.has(url) ? { storageKey: media.get(url)!.storageKey, content: "" } : {};
    const graph: CanvasGraph = {
        nodes: workflow.nodes.map(node => {
            const { references, images, mediaResults, storageKey, ...metadata } = node.metadata ?? {};
            const model = workflow.models[node.id];
            return {
                ...node,
                metadata: {
                    ...metadata,
                    ...(mediaKinds.has(node.type) ? localMedia(metadata.content) : {}),
                    ...(mediaResults && { mediaResults: mediaResults.map(({ storageKey, ...result }) => ({ ...result, ...localMedia(result.content) })) }),
                    ...(images && { images: images.map(({ storageKey, ...image }) => ({ ...image, ...localMedia(image.content) })) }),
                    ...(references && { references: references.map(url => {
                        const item = media.get(url)!;
                        return { storageKey: item.storageKey, kind: item.mimeType.split("/")[0] as MediaKind };
                    }) }),
                    ...(model && { model: resolveTutorialModel(model) }),
                },
            };
        }),
        connections: workflow.connections,
    };
    return { graph, media: [...media.values()] };
}

export async function graphFromArchive(archive: WorkArchive, documentId: string, signal: AbortSignal) {
    const entry = archive.entries.find(entry => entry.kind === "canvas" && entry.document.id === documentId);
    if (!entry || entry.kind !== "canvas") throw new Error("请选择导出包中的画布");
    const document = entry.document;
    preflight(document);
    const files = new Map(archive.files.map(file => [archiveResourceId(file.resource), file.blob]));
    const saved = new Map<string, MediaValue>();
    const local = async (kind: MediaKind, { storageKey, content }: MediaValue): Promise<MediaValue> => {
        signal.throwIfAborted();
        if (!storageKey) {
            if (content) throw new Error("请将画布的外部媒体保存为本地文件后重新导出");
            return {};
        }
        const resourceId = archiveResourceId({ collection: kind === "image" ? "images" : "media", key: storageKey });
        const cached = saved.get(resourceId);
        if (cached) return cached;
        const blob = files.get(resourceId);
        if (!blob?.type.startsWith(`${kind}/`)) throw new Error("画布导出包缺少匹配的媒体文件");
        const value = kind === "image" ? await prepareImage(blob, signal) : await uploadMediaFile(blob, "tutorial", signal);
        const result = { storageKey: value.storageKey, content: "", bytes: value.bytes, mimeType: value.mimeType };
        saved.set(resourceId, result);
        return result;
    };
    const nodes: CanvasGraph["nodes"] = [];
    for (const node of document.nodes) {
        const source = node.metadata;
        if (!source) { nodes.push(node); continue; }
        const metadata = { ...source };
        if (mediaKinds.has(node.type)) Object.assign(metadata, await local(node.type as MediaKind, source));
        if (source.mediaResults && (node.type === "video" || node.type === "audio")) {
            const kind = node.type;
            metadata.mediaResults = [];
            for (const result of source.mediaResults) metadata.mediaResults.push({ ...result, ...await local(kind, result) });
        }
        if (source.images) metadata.images = await Promise.all(source.images.map(async image => ({ ...image, ...await local("image", image) })));
        if (source.references) {
            metadata.references = [];
            for (const reference of source.references) {
                const value = await local(reference.kind, "storageKey" in reference ? reference : { content: reference.url });
                if (value.storageKey) metadata.references.push({ kind: reference.kind, storageKey: value.storageKey });
            }
        }
        nodes.push({ ...node, metadata });
    }
    return { title: document.title, graph: { nodes, connections: document.connections } };
}

export async function workflowFromGraph(graph: CanvasGraph, known: WorkflowEditorMedia[], signal: AbortSignal, upload: boolean) {
    preflight(graph);
    const session = assertCloudSession(undefined, true);
    const existing = new Map(known.map(({ storageKey, ...item }) => [storageKey, item]));
    const uploaded = new Map<string, WorkflowMedia>();
    const media = new Map<string, WorkflowMedia>();
    const resolve = async (kind: MediaKind, { storageKey, content }: MediaValue) => {
        signal.throwIfAborted();
        if (!storageKey && !content) return undefined;
        const source = storageKey || content!;
        let item = storageKey ? existing.get(storageKey) : undefined;
        item ??= uploaded.get(source);
        if (!item) {
            if (!upload) throw new Error("请先保存流程中的新媒体，再导出 JSON");
            const blob = kind === "image" ? await readImageBlob(storageKey, content, { signal }) : await readMediaBlob(storageKey, content, { signal });
            if (!blob.type.startsWith(`${kind}/`)) throw new Error("流程媒体类型与节点不匹配");
            assertCloudSession(session, true);
            const { id, mimeType, bytes, sha256 } = await uploadPublicFile(new File([blob], "tutorial-media", { type: blob.type }), signal);
            item = { mediaId: id, mimeType, bytes, sha256 };
            uploaded.set(source, item);
        }
        media.set(item.mediaId, item);
        return { content: workflowMediaUrl(item.mediaId), storageKey: workflowMediaKey(item.mediaId), bytes: item.bytes, mimeType: item.mimeType };
    };
    const workflow: WorkflowDocument = { version: 1, nodes: [], connections: graph.connections.map(({ id, fromNodeId, toNodeId }) => ({ id, fromNodeId, toNodeId })), models: {}, media: [] };
    for (const { id, type, title, position, width, height, metadata: source = {} } of graph.nodes) {
        const metadata = Object.fromEntries(workflowMetadataKeys.filter(key => key in source).map(key => [key, source[key]])) as WorkflowMetadata;
        delete metadata.storageKey;
        if (mediaKinds.has(type)) {
            delete metadata.content;
            Object.assign(metadata, await resolve(type as MediaKind, source));
        }
        if (source.mediaResults && (type === "video" || type === "audio")) {
            metadata.mediaResults = [];
            for (const { id, naturalWidth, naturalHeight, durationMs, ...result } of source.mediaResults) {
                const value = await resolve(type, result);
                if (!value) throw new Error("流程媒体结果缺少原件");
                metadata.mediaResults.push({ id, naturalWidth, naturalHeight, durationMs, ...value });
            }
        }
        if (source.texts) metadata.texts = source.texts.map(({ id, content, status }) => ({ id, content, status: status as "idle" | "success" }));
        if (source.images) {
            metadata.images = [];
            for (const image of source.images) {
                const value = await resolve("image", image);
                metadata.images.push({ id: image.id, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight, status: image.status as "idle" | "success", ...(value ?? { content: "", bytes: 0, mimeType: "" }) });
            }
        }
        if (source.references) {
            metadata.references = [];
            for (const reference of source.references) {
                const value = await resolve(reference.kind, "storageKey" in reference ? reference : { content: reference.url });
                if (value) metadata.references.push(value.content);
            }
        }
        if (source.model && type !== "group") workflow.models[id] = { name: modelOptionName(source.model), capability: source.generationMode ?? (type === "config" ? "image" : type as WorkflowCapability) };
        workflow.nodes.push({ id, type: type as WorkflowDocument["nodes"][number]["type"], title, position, width, height, metadata });
    }
    workflow.media = [...media.values()];
    assertCloudSession(session, true);
    signal.throwIfAborted();
    return parseWorkflowDocument(workflow);
}

function preflight(document: CanvasGraph & Pick<CanvasDocument, "pluginDomains">) {
    if (!document.nodes.length) throw new Error("请至少添加一个流程节点");
    if (document.pluginDomains?.length || document.nodes.some(node => !workflowNodeTypes.some(type => type === node.type) || node.metadata?.attachments?.length)) {
        throw new Error("教程流程仅支持内置节点，不能包含插件数据或附件槽位");
    }
    for (const { metadata } of document.nodes) {
        if ([metadata?.status, ...(metadata?.images?.map(item => item.status) || []), ...(metadata?.texts?.map(item => item.status) || [])].some(status => status === "loading" || status === "error")) {
            throw new Error("请先完成或清理生成中、失败的节点和子项");
        }
    }
}
