import { z } from "zod";
import type { StorageAdapter } from "@infinite-canvas/shared/storage";
import { canvasDocumentSchema, canvasNodeSchema, nodeMetadataSchema } from "@infinite-canvas/shared/canvas/schema/canvas";
import { mapCanvasResources } from "@infinite-canvas/shared/canvas/ops/archive-resources";
import { applyOps } from "@infinite-canvas/shared/canvas/ops/apply";
import { archiveResources, type ArchiveResource } from "@infinite-canvas/shared/work-archive";
import { assetLibraryKey, assetLibrarySchema, assetResources, assetSchema, generationResources, portableGenerationRecord } from "@infinite-canvas/shared/sync-records";
import { assertPortableData } from "./contracts";

export const cloudRecordSchema = z.object({
    domain: z.enum(["canvas", "assets", "image-workbench", "video-workbench"]), id: z.string().min(1),
    revision: z.number().int().nonnegative(), deleted: z.boolean(), data: z.record(z.unknown()).nullable(), media: z.array(z.string().min(1)),
}).strict().refine((record) => record.deleted ? record.data === null && record.media.length === 0 : record.data?.id === record.id);
export type CloudRecord = z.infer<typeof cloudRecordSchema>;
export type CloudDomain = CloudRecord["domain"];
export const recordKey = (record: Pick<CloudRecord, "domain" | "id">) => JSON.stringify([record.domain, record.id]);
// 沿用 ca8c885 的排序 JSON 基线，不依赖 workbench 未声明的传递依赖。
export const recordHash = (record: Pick<CloudRecord, "deleted" | "data">) => JSON.stringify([record.deleted, record.data], (_key, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
});

/** 旧服务器记录没有 schemaVersion；仅转换已知的宿主节点，不猜测插件或任务协议。 */
function canvasData(data: Record<string, unknown>) {
    if (data.schemaVersion !== undefined && data.schemaVersion !== 1) throw new Error("画布版本不支持，请使用对应版本导出作品包");
    const legacy = data.schemaVersion === undefined;
    if (!Array.isArray(data.nodes)) throw new Error("画布节点格式不支持");
    const nodes = data.nodes.map((input) => {
        if (!input || typeof input !== "object") throw new Error("画布节点格式不支持");
        const node = input as Record<string, unknown>;
        const raw = (node.metadata ?? {}) as Record<string, unknown>;
        if (legacy && !["text", "image", "video", "audio", "group"].includes(String(node.type))) throw new Error("旧画布包含不支持的节点，请在旧版导出恢复");
        const metadata = legacy ? Object.fromEntries(Object.keys(nodeMetadataSchema.shape).filter((key) => key in raw).map((key) => [key, raw[key]])) : { ...raw };
        for (const key of ["tasks", "webVideoTask", "webVideoSubmissionId", "errorDetails"]) delete metadata[key];
        if (metadata.status === "loading") metadata.status = "idle";
        if (["image", "video", "audio"].includes(String(node.type)) && metadata.storageKey) metadata.content = "";
        if (Array.isArray(metadata.images)) metadata.images = metadata.images.map((image) => {
            if (!image || typeof image !== "object") throw new Error("图片格式不支持");
            return { ...image, ...(image.storageKey && { content: "" }), ...(image.status === "loading" && { status: "idle" }) };
        });
        if (legacy && Array.isArray(metadata.references)) metadata.references = metadata.references.map((ref) => {
            if (typeof ref !== "string") throw new Error("旧参考图格式不支持");
            if (/^(image|video|audio|video-reference|audio-reference|file):/.test(ref)) {
                if (ref.startsWith("file:")) throw new Error("旧附件类型无法确认，请在旧版导出恢复");
                return { kind: ref.startsWith("image:") ? "image" : /^(audio|audio-reference):/.test(ref) ? "audio" : "video", storageKey: ref };
            }
            return { kind: "image", url: ref };
        });
        return canvasNodeSchema.parse({ ...node, metadata });
    });
    const document = canvasDocumentSchema.parse({
        schemaVersion: 1, id: data.id, title: data.title, createdAt: data.createdAt, updatedAt: data.updatedAt,
        nodes, connections: data.connections, ...(data.pluginDomains !== undefined && { pluginDomains: data.pluginDomains }),
    });
    applyOps({ nodes: [], connections: [] }, [{ type: "replace_graph", graph: document }]);
    return mapCanvasResources(document, (ref) => ref.key);
}

export function portableRecord(input: unknown): CloudRecord {
    const record = cloudRecordSchema.parse(input);
    if (record.deleted) return record;
    let data: Record<string, unknown>;
    switch (record.domain) {
        case "canvas": data = canvasData(record.data!); break;
        case "assets": {
            const asset = assetSchema.parse(record.data);
            if (asset.kind !== "text" && asset.data.storageKey) {
                if ("dataUrl" in asset.data) asset.data.dataUrl = "";
                if ("url" in asset.data) asset.data.url = "";
            }
            asset.coverUrl = "";
            data = asset;
            break;
        }
        default: data = portableGenerationRecord(record.domain === "image-workbench" ? "image" : "video", record.data);
    }
    assertPortableData(data);
    return { ...record, data };
}

export function recordResources(record: CloudRecord): ArchiveResource[] {
    if (record.deleted) return [];
    if (record.domain === "canvas") return [...archiveResources({ kind: "canvas", document: canvasDocumentSchema.parse(record.data), threads: [] }).values()];
    if (record.domain === "assets") return assetResources(assetSchema.parse(record.data));
    const kind = record.domain === "image-workbench" ? "image" : "video";
    return generationResources(kind, portableGenerationRecord(kind, record.data));
}

export function resourceStore(storage: StorageAdapter, ref: ArchiveResource) {
    return ref.collection === "plugin-files" ? storage.pluginFiles(ref.owner) : storage[ref.collection];
}

export async function readCloudRecords(storage: StorageAdapter): Promise<CloudRecord[]> {
    const records: CloudRecord[] = [];
    const add = (domain: CloudDomain, id: string, data: unknown) => { records.push(portableRecord({ domain, id, data, revision: 0, deleted: false, media: [] })); };
    await storage.projects.iterate<unknown, void>((value, id) => { add("canvas", id, value); });
    const library = await storage.state.getItem(assetLibraryKey);
    if (library !== null) for (const asset of assetLibrarySchema.parse(typeof library === "string" ? JSON.parse(library) : library).state.assets) add("assets", asset.id, asset);
    await storage.imageRecords.iterate<unknown, void>((value, id) => { add("image-workbench", id, value); });
    await storage.videoRecords.iterate<unknown, void>((value, id) => { add("video-workbench", id, value); });
    return records;
}

export async function applyCloudRecord(storage: StorageAdapter, record: CloudRecord) {
    if (record.domain === "assets") {
        await storage.editAssetLibrary({ put: record.deleted ? [] : [assetSchema.parse(record.data)], remove: record.deleted ? [record.id] : [] });
        return;
    }
    const store = record.domain === "canvas" ? storage.projects : record.domain === "image-workbench" ? storage.imageRecords : storage.videoRecords;
    if (record.deleted) await store.removeItem(record.id);
    else await store.setItem(record.id, record.data);
}
