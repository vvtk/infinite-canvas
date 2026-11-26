import { canvasDocumentSchema, canvasNodeSchema, nodeMetadataSchema, type CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import { applyOps } from "@infinite-canvas/shared/canvas/ops/apply";
import { mapCanvasResources } from "@infinite-canvas/shared/canvas/ops/archive-resources";
import { assetSchema, assetLibraryKey, assetLibrarySchema, type StoredAsset } from "@infinite-canvas/shared/sync-records";
import type { StorageAdapter } from "@infinite-canvas/shared/storage";
import { archivePreferencesSchema, archiveResources, assertArchiveInstall, type ArchiveInstall, type ArchivePreferences } from "@infinite-canvas/shared/work-archive";
import { portableRecord, recordResources, applyCloudRecord, type CloudRecord } from "@workbench/features/cloud-data/records";
import { readCloudDeletions } from "@workbench/features/cloud-data/deletions";
import { assertPortableData } from "@workbench/features/cloud-data/contracts";
import { openDatabase, readIDBRequest } from "@workbench/utils/indexed-db";

const projectKey = "infinite-canvas:canvas_store";
const assetKey = "infinite-canvas:asset_store";
type PreparedProject = { install: ArchiveInstall; preferences?: ArchivePreferences };
export type LegacyImportPlan = {
    source: { database: string; userId: string | null; version: 0 };
    missingMedia: MissingLegacyMedia[];
    projects: PreparedProject[];
    assets: { asset: StoredAsset; files: ArchiveInstall["files"] }[];
    histories: { record: CloudRecord; files: ArchiveInstall["files"] }[];
    issues: string[];
};

export type MissingLegacyMedia = { database: string; collection: "images" | "media"; key: string };
export type LegacyScanOptions = {
    userId: string | null;
    recoverMedia?: (missing: MissingLegacyMedia) => Promise<Blob | null>;
};
const scannedPlans = new WeakMap<LegacyImportPlan, LegacyImportPlan>();

function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("旧数据格式不支持");
    return value as Record<string, unknown>;
}
function state(value: unknown) {
    if (value === null) return {};
    const parsed = record(typeof value === "string" ? JSON.parse(value) : value);
    if (parsed.version !== undefined && parsed.version !== 0) throw new Error("旧数据版本不支持");
    return record(parsed.state);
}
function list(value: unknown): unknown[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new Error("旧数据列表格式不支持");
    return value;
}
async function digest(value: Uint8Array) {
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", value as BufferSource)), (n) => n.toString(16).padStart(2, "0")).join("");
}
function safeUrl(value: unknown): string {
    if (typeof value !== "string" || !value) return "";
    if (/^data:(image|video|audio)\//.test(value)) return value;
    try {
        const url = new URL(value);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "";
        if ([...url.searchParams.keys()].some((key) => /token|secret|key|auth|signature|credential/i.test(key))) return "";
        return value;
    } catch { return ""; }
}

/** 明确选择旧库；只打开已存在的 IndexedDB，所有源事务只读，不加载配置和认证记录。 */
export async function scanLegacyBrowserImport(database: string, options: LegacyScanOptions, signal?: AbortSignal): Promise<LegacyImportPlan> {
    if (database !== "infinite-canvas" && !/^infinite-canvas:account:[^\s]+$/.test(database)) throw new Error("请选择旧版浏览器数据库");
    const owner = database === "infinite-canvas" ? null : database.slice("infinite-canvas:account:".length);
    if (owner !== options.userId) throw new Error("只能导入当前账号所属的旧数据；访客数据请切换访客空间");
    const db = await openDatabase(database);
    const read = async (store: string, key: string): Promise<unknown> => {
        signal?.throwIfAborted();
        if (!db?.objectStoreNames.contains(store)) return null;
        return (await readIDBRequest(db.transaction(store, "readonly").objectStore(store).get(key))) ?? null;
    };
    try {
        const id = (_kind: string, value: unknown) => {
            if (typeof value !== "string" || !value) throw new Error("旧记录缺少标识");
            return value; // 同一账号的同一记录保留旧 ID，不创建重复记录。
        };
        const missingMedia: MissingLegacyMedia[] = [];
        const files = new Map<string, ArchiveInstall["files"][number]>();
        const media = async (collection: "images" | "media", key: string) => {
            const cache = `${collection}:${key}`;
            if (files.has(cache)) return files.get(cache)!.resource.key;
            let blob = await read(collection === "images" ? "image_files" : "media_files", key);
            if (!(blob instanceof Blob)) {
                const missing = { database, collection, key };
                blob = await options.recoverMedia?.(missing);
                if (!(blob instanceof Blob) && !missingMedia.some((item) => item.collection === collection && item.key === key)) missingMedia.push(missing);
            }
            signal?.throwIfAborted();
            if (!(blob instanceof Blob)) throw new Error(`缺少本地媒体原件：${collection}/${key}`);
            const next = key;
            files.set(cache, { resource: { collection, key: next }, blob });
            return next;
        };
        const fileList = (keys: Set<string>) => [...new Map([...files.values()].filter((file) => keys.has(`${file.resource.collection}:${file.resource.key}`)).map((file) => [`${file.resource.collection}:${file.resource.key}`, file])).values()];
        const plan: LegacyImportPlan = { source: { database, userId: owner, version: 0 }, missingMedia, projects: [], assets: [], histories: [], issues: [] };
        const getState = async (key: string) => {
            const value = await read("app_state", key);
            // 旧版 guest 的明确 localStorage 回退；账号绝不读取 guest 数据。
            return state(value ?? (database === "infinite-canvas" ? localStorage.getItem(key) : null));
        };
        const projects = await getState(projectKey);
        const deleted = new Set(list(projects.deletedProjects).map((item) => record(item).id));
        for (const [index, input] of list(projects.projects).entries()) {
            try {
                const source = record(input);
                if (deleted.has(source.id)) continue;
                const nodes: CanvasNodeData[] = [];
                for (const inputNode of list(source.nodes)) {
                    const node = record(inputNode);
                    if (!["image", "text", "video", "audio", "group"].includes(String(node.type))) throw new Error("包含不支持的旧节点");
                    const raw = node.metadata === undefined ? {} : record(node.metadata);
                    // 不携带旧版执行任务、调用记录、任意插件字段和渠道配置。
                    const metadata = Object.fromEntries(Object.keys(nodeMetadataSchema.shape).filter((key) => key in raw && !["references", "tasks", "webVideoTask", "webVideoSubmissionId", "attachments"].includes(key)).map((key) => [key, raw[key]]));
                    const kind = node.type === "image" ? "images" : "media";
                    if (typeof raw.storageKey === "string") metadata.storageKey = await media(kind, raw.storageKey);
                    if (node.type !== "text" && typeof raw.content === "string") {
                        metadata.content = metadata.storageKey ? "" : safeUrl(raw.content);
                        if (raw.content && !metadata.content && !metadata.storageKey) throw new Error("媒体地址失效或含敏感参数");
                    }
                    if (Array.isArray(raw.images)) metadata.images = await Promise.all(raw.images.map(async (inputImage) => {
                        const image = record(inputImage);
                        const storageKey = typeof image.storageKey === "string" ? await media("images", image.storageKey) : undefined;
                        const content = storageKey ? "" : safeUrl(image.content);
                        if (image.content && !storageKey && !content) throw new Error("图片原件不可恢复");
                        return { id: image.id, content, storageKey, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight, mimeType: image.mimeType, bytes: image.bytes, status: image.status === "loading" ? "idle" : image.status };
                    }));
                    metadata.references = await Promise.all(list(raw.references).map(async (ref) => {
                        if (typeof ref !== "string") throw new Error("旧参考格式不支持");
                        if (/^(image|video|audio|video-reference|audio-reference|file):/.test(ref)) {
                            if (ref.startsWith("file:")) throw new Error("旧附件类型无法确认，请在旧版导出恢复");
                            const refKind = ref.startsWith("image:") ? "image" : /^(audio|audio-reference):/.test(ref) ? "audio" : "video";
                            return { kind: refKind, storageKey: await media(refKind === "image" ? "images" : "media", ref) };
                        }
                        const url = safeUrl(ref);
                        if (!url) throw new Error("参考地址不可恢复");
                        return { kind: "image", url };
                    }));
                    delete metadata.errorDetails;
                    if (metadata.status === "loading") metadata.status = "idle";
                    nodes.push(canvasNodeSchema.parse({ ...node, metadata }));
                }
                const document = canvasDocumentSchema.parse({ schemaVersion: 1, id: id("project", source.id), title: source.title, createdAt: source.createdAt, updatedAt: source.updatedAt, nodes, connections: list(source.connections).map((item) => { const c = record(item); return { id: c.id, fromNodeId: c.fromNodeId, toNodeId: c.toNodeId }; }) });
                assertPortableData(document);
                applyOps({ nodes: [], connections: [] }, [{ type: "replace_graph", graph: document }]);
                const target = { kind: "canvas" as const, document: mapCanvasResources(document, (resource) => resource.key), threads: [] };
                const keys = new Set([...archiveResources(target).values()].map((ref) => `${ref.collection}:${ref.key}`));
                const install = { target, files: fileList(keys) };
                const parsed = archivePreferencesSchema.safeParse({ viewport: source.viewport, backgroundMode: source.backgroundMode, showImageInfo: source.showImageInfo });
                const preferences = parsed.success ? parsed.data : undefined;
                assertArchiveInstall(install, preferences);
                plan.projects.push({ install, preferences });
                if (list(source.chatSessions).length) plan.issues.push(`项目 ${index + 1}：旧聊天未导入`);
            } catch (error) { signal?.throwIfAborted(); plan.issues.push(`项目 ${index + 1}：${error instanceof Error ? error.message : "格式不支持"}，整项跳过`); }
        }
        const assets = await getState(assetKey);
        for (const [index, input] of list(assets.assets).entries()) {
            try {
                const source = record(input);
                const data = record(source.data);
                const keys = new Set<string>();
                const storageKey = source.kind !== "text" && typeof data.storageKey === "string" ? await media(source.kind === "image" ? "images" : "media", data.storageKey) : undefined;
                if (storageKey) keys.add(`${source.kind === "image" ? "images" : "media"}:${storageKey}`);
                const url = storageKey ? "" : safeUrl(source.kind === "image" ? data.dataUrl : data.url);
                if (source.kind !== "text" && !storageKey && !url) throw new Error("素材原件不可恢复");
                const asset = assetSchema.parse({ id: id("asset", source.id), kind: source.kind, title: source.title, createdAt: source.createdAt, updatedAt: source.updatedAt, coverUrl: "", note: typeof source.note === "string" ? source.note : undefined,
                    data: source.kind === "text" ? { content: data.content } : { storageKey, width: data.width, height: data.height, bytes: data.bytes, mimeType: data.mimeType, ...(source.kind === "image" ? { dataUrl: url } : { url }) } });
                assertPortableData(asset);
                plan.assets.push({ asset, files: fileList(keys) });
            } catch (error) { signal?.throwIfAborted(); plan.issues.push(`素材 ${index + 1}：${error instanceof Error ? error.message : "格式不支持"}，整项跳过`); }
        }
        // ca8c885 的两个工作台按 ID 独立保存；不打开任务、频道和配置 store。
        for (const kind of ["image", "video"] as const) {
            const storeName = `${kind}_generation_logs`;
            if (!db?.objectStoreNames.contains(storeName)) continue;
            const sourceStore = db.transaction(storeName, "readonly").objectStore(storeName);
            const [keys, values] = await Promise.all([readIDBRequest(sourceStore.getAllKeys()), readIDBRequest(sourceStore.getAll())]);
            for (const [index, input] of values.entries()) {
                signal?.throwIfAborted();
                try {
                    const source = record(input);
                    const recordId = id(kind, source.id);
                    if (keys[index] !== recordId) throw new Error("记录 ID 与旧存储键不一致");
                    const prepareMedia = async (input: unknown, collection: "images" | "media") => {
                        const value = record(input);
                        if (typeof value.storageKey === "string" && value.storageKey) {
                            await media(collection, value.storageKey);
                            const blob = files.get(`${collection}:${value.storageKey}`)!.blob;
                            return { ...value, mimeType: typeof value.mimeType === "string" && value.mimeType ? value.mimeType : blob.type || "application/octet-stream" };
                        }
                        return value;
                    };
                    const references = await Promise.all(list(source.references).map((value) => prepareMedia(value, "images")));
                    const data = { ...source, references,
                        ...(kind === "image" ? { images: await Promise.all(list(source.images).map((value) => prepareMedia(value, "images"))) }
                            : source.video ? { video: await prepareMedia(source.video, "media") } : {}),
                    };
                    // converter 白名单移除 task/error/执行凭据，并把 pending 降级为 interrupted。
                    const history = portableRecord({ domain: kind === "image" ? "image-workbench" : "video-workbench", id: recordId, revision: 0, deleted: false, data, media: [] });
                    const resources = recordResources(history);
                    const needed = new Set(resources.map((ref) => `${ref.collection}:${ref.key}`));
                    plan.histories.push({ record: history, files: fileList(needed) });
                    if (source.status === "pending") plan.issues.push(`${kind} 历史 ${recordId}：运行中任务已标记为已中断，不迁移任务凭据或自动恢复执行`);
                } catch (error) {
                    signal?.throwIfAborted();
                    plan.issues.push(`${kind} 历史 ${String(keys[index])}：${error instanceof Error ? error.message : "格式不支持"}，整项跳过`);
                }
            }
        }
        scannedPlans.set(plan, structuredClone(plan));
        return plan;
    } finally { db?.close(); }
}

/** 只用于显式确认过的预览。稳定 ID、文件内容哈希；不覆盖已有目标，失败可重新扫描重试。 */
export async function importLegacyBrowserData(plan: LegacyImportPlan, storage: StorageAdapter, options: { userId: string | null; assertOwner: () => void }, signal?: AbortSignal) {
    if (storage.kind !== "browser") throw new Error("旧浏览器数据仅可导入浏览器存储");
    const snapshot = scannedPlans.get(plan);
    if (!snapshot || snapshot.source.userId !== options.userId) throw new Error("导入计划不属于当前账号，请重新预览");
    plan = snapshot;
    const ledgerKey = `legacy-import:${plan.source.database}`;
    const completed = new Set(await storage.preferences.getItem<string[]>(ledgerKey) ?? []);
    const mark = async (id: string) => { checkpoint(); completed.add(id); await storage.preferences.setItem(ledgerKey, [...completed]); };
    const receipt: LegacyImportReceipt = { imported: 0, skipped: 0, failed: [], issues: [...plan.issues] };
    const checkpoint = () => { signal?.throwIfAborted(); options.assertOwner(); };
    checkpoint();
    for (const { install, preferences } of plan.projects) {
        checkpoint();
        try {
            if (install.target.kind !== "canvas") throw new Error("导入计划无效");
            const document = install.target.document;
            const itemKey = `project:${document.id}`;
            const deleted = await storage.preferences.getItem<{ id: string }[]>("deletedProjects");
            if (completed.has(itemKey) || deleted?.some((item) => item.id === document.id)) { receipt.skipped++; continue; }
            const existing = await storage.projects.getItem(document.id);
            if (existing !== null) { await mark(itemKey); receipt.skipped++; continue; }
            assertArchiveInstall(install, preferences);
            await checkFiles(install.files, storage);
            checkpoint();
            await storage.installArchive(install, preferences);
            await mark(itemKey);
            receipt.imported++;
        } catch (error) { checkpoint(); receipt.failed.push({ id: install.target.kind === "canvas" ? install.target.document.id : "", message: error instanceof Error ? error.message : "保存失败" }); }
    }
    for (const { asset, files } of plan.assets) {
        checkpoint();
        try {
            const itemKey = `asset:${asset.id}`;
            if (completed.has(itemKey)) { receipt.skipped++; continue; }
            const library = await storage.state.getItem(assetLibraryKey);
            const current = library === null ? [] : assetLibrarySchema.parse(typeof library === "string" ? JSON.parse(library) : library).state.assets;
            if (current.some((item) => item.id === asset.id)) { await mark(itemKey); receipt.skipped++; continue; }
            await checkFiles(files, storage);
            checkpoint();
            for (const { resource, blob } of files) {
                if (resource.collection === "plugin-files") throw new Error("导入计划无效");
                if (await storage[resource.collection].getItem(resource.key) === null) await storage[resource.collection].setItem(resource.key, blob);
            }
            checkpoint();
            assertPortableData(asset);
            await storage.editAssetLibrary({ put: [assetSchema.parse(asset)], remove: [] });
            await mark(itemKey);
            receipt.imported++;
        } catch (error) { checkpoint(); receipt.failed.push({ id: asset.id, message: error instanceof Error ? error.message : "保存失败" }); }
    }
    for (const { record: history, files } of plan.histories) {
        checkpoint();
        try {
            const itemKey = `${history.domain}:${history.id}`;
            const store = history.domain === "image-workbench" ? storage.imageRecords : storage.videoRecords;
            const deleted = await readCloudDeletions(storage.preferences);
            if (completed.has(itemKey) || deleted.has(JSON.stringify([history.domain, history.id]))) { receipt.skipped++; continue; }
            if (await store.getItem(history.id) !== null) { await mark(itemKey); receipt.skipped++; continue; }
            await checkFiles(files, storage);
            for (const { resource, blob } of files) {
                checkpoint();
                if (resource.collection === "plugin-files") throw new Error("导入计划无效");
                if (await storage[resource.collection].getItem(resource.key) === null) await storage[resource.collection].setItem(resource.key, blob);
            }
            checkpoint();
            await applyCloudRecord(storage, portableRecord(history));
            await mark(itemKey);
            receipt.imported++;
        } catch (error) { checkpoint(); receipt.failed.push({ id: history.id, message: error instanceof Error ? error.message : "保存失败" }); }
    }
    return receipt;
}

export type LegacyImportReceipt = { imported: number; skipped: number; failed: { id: string; message: string }[]; issues: string[] };

async function checkFiles(files: ArchiveInstall["files"], storage: StorageAdapter) {
    for (const { resource, blob } of files) {
        if (resource.collection === "plugin-files") throw new Error("导入计划无效");
        const current = await storage[resource.collection].getItem<Blob>(resource.key);
        if (current !== null && (!(current instanceof Blob) || await digest(new Uint8Array(await current.arrayBuffer())) !== await digest(new Uint8Array(await blob.arrayBuffer())))) throw new Error(`原件键冲突：${resource.collection}/${resource.key}，已有内容已保留`);
    }
}
