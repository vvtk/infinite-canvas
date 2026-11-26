import {archiveResourceId, decodeWorkArchive, type WorkArchive} from "@infinite-canvas/shared/work-archive";
import type {CanvasDocument} from "@infinite-canvas/shared/canvas/schema/canvas";
import {adminRequest, uploadPublicFile, type LibraryData, type LibraryItem} from "./admin";
import {assertCloudSession} from "./runtime";
import {parseWorkflowDocument, workflowMetadataKeys} from "./tutorial-workflow-schema";
import {workflowMediaKey, workflowMediaUrl, type WorkflowCapability, type WorkflowDocument, type WorkflowMetadata} from "./tutorial-workflow-types";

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

export function saveTutorial(data: LibraryData, published: boolean, position: number, item?: Pick<LibraryItem, "id" | "revision"> | null) {
    if (!Number.isFinite(position)) throw new Error("排序值必须是有限数字");
    return adminRequest<{id?: string}>(item ? `/tutorials/${encodeURIComponent(item.id)}` : "/tutorials", {
        data: tutorialDataForSave(data), published, position, ...(item ? {revision: item.revision} : {}),
    }, item ? "PATCH" : "POST");
}

/** 读取与画布“导出当前画布”相同的作品包，仅在内存解码，不写入私人工作区。 */
export async function readTutorialArchive(file: File) {
    const archive = decodeWorkArchive(new Uint8Array(await file.arrayBuffer()));
    if (!archive.entries.some(entry => entry.kind === "canvas")) throw new Error("导出包中没有画布");
    return archive;
}

/** 明确将选中的画布转为旧教程协议；公共媒体上传与教程保存是两个独立步骤。 */
export async function workflowFromArchive(archive: WorkArchive, documentId: string) {
    const session = assertCloudSession(undefined, true);
    const entry = archive.entries.find(entry => entry.kind === "canvas" && entry.document.id === documentId);
    if (!entry || entry.kind !== "canvas") throw new Error("请选择导出包中的画布");
    const document = entry.document;
    preflight(document);
    const files = new Map(archive.files.map(file => [archiveResourceId(file.resource), file.blob]));
    const uploaded = new Map<string, Awaited<ReturnType<typeof uploadPublicFile>>>();
    const media = new Map<string, WorkflowDocument["media"][number]>();
    const resolveMedia = async (kind: string, storageKey?: string, content?: string) => {
        if (!storageKey) {
            if (content) throw new Error("请将画布的外部媒体保存为本地文件后重新导出");
            return undefined;
        }
        const resourceId = archiveResourceId({collection: kind === "image" ? "images" : "media", key: storageKey});
        const blob = files.get(resourceId);
        if (!blob || !blob.type.startsWith(`${kind}/`)) throw new Error("画布导出包缺少匹配的媒体文件");
        let result = uploaded.get(resourceId);
        if (!result) {
            assertCloudSession(session, true);
            result = await uploadPublicFile(new File([blob], "tutorial-media", {type: blob.type}));
            assertCloudSession(session, true);
            uploaded.set(resourceId, result);
        }
        media.set(result.id, {mediaId: result.id, mimeType: result.mimeType, bytes: result.bytes, sha256: result.sha256});
        return {content: workflowMediaUrl(result.id), storageKey: workflowMediaKey(result.id), bytes: result.bytes, mimeType: result.mimeType};
    };
    const workflow: WorkflowDocument = {version: 1, nodes: [], connections: document.connections.map(edge => ({id: edge.id, fromNodeId: edge.fromNodeId, toNodeId: edge.toNodeId})), models: {}, media: []};
    for (const node of document.nodes) {
        const original = node.metadata || {};
        const metadata = Object.fromEntries(workflowMetadataKeys.filter(key => key in original).map(key => [key, original[key]])) as WorkflowMetadata;
        delete metadata.references;
        if (original.texts) metadata.texts = original.texts.map(item => ({id: item.id, status: item.status as "idle" | "success", content: item.content}));
        if (["image", "video", "audio"].includes(node.type)) {
            const value = await resolveMedia(node.type, original.storageKey, original.content);
            if (value) Object.assign(metadata, value);
        }
        if (original.images) {
            metadata.images = [];
            for (const image of original.images) {
                const value = await resolveMedia("image", image.storageKey, image.content);
                if (!value) throw new Error("图片子项缺少可发布的文件");
                metadata.images.push({id: image.id, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight, ...value, status: image.status as "idle" | "success"});
            }
        }
        if (original.references?.length) {
            metadata.references = [];
            for (const reference of original.references) {
                const value = await resolveMedia(reference.kind, "storageKey" in reference ? reference.storageKey : undefined, "url" in reference ? reference.url : undefined);
                if (value) metadata.references.push(value.content);
            }
        }
        if (typeof original.model === "string" && original.model && node.type !== "group") {
            const separator = original.model.indexOf("::");
            const name = separator >= 0 ? original.model.slice(separator + 2) : original.model;
            workflow.models[node.id] = {name, capability: node.type as WorkflowCapability};
        }
        workflow.nodes.push({id: node.id, type: node.type as WorkflowDocument["nodes"][number]["type"], title: node.title, position: node.position, width: node.width, height: node.height, metadata});
    }
    workflow.media = [...media.values()];
    assertCloudSession(session, true);
    return {title: document.title, workflow: parseWorkflowDocument(workflow)};
}

function preflight(document: CanvasDocument) {
    if (document.pluginDomains?.length || document.nodes.some(node => !["text", "image", "video", "audio", "group"].includes(node.type))) {
        throw new Error("旧教程格式不能承载插件节点或插件数据，请先导出仅含内置节点的画布");
    }
    for (const node of document.nodes) {
        const metadata = node.metadata;
        if (metadata?.attachments?.length) throw new Error("旧教程格式不能承载附件槽位，请先整理画布附件");
        if ([metadata?.status, ...(metadata?.images?.map(item => item.status) || []), ...(metadata?.texts?.map(item => item.status) || [])].some(status => status && status !== "idle" && status !== "success")) {
            throw new Error("请先完成或清理生成中、失败的节点和子项，再导出画布");
        }
    }
}
