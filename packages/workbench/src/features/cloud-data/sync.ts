import { z } from "zod";
import { blobSha256 } from "@infinite-canvas/shared/utils/sha256";
import { archiveResourceId, archiveResourceSchema, type ArchiveResource } from "@infinite-canvas/shared/work-archive";
import { assertDataOwner, type DataAccountAdapter, type DataNamespace } from "./contracts";
import { cloudMetadata, acknowledgeCloudDeletion, readCloudDeletions, stageCloudDeletion } from "./deletions";
import { applyCloudRecord, cloudRecordSchema, portableRecord, readCloudRecords, recordHash, recordKey, recordResources, resourceStore, type CloudDomain, type CloudRecord } from "./records";

const baselineSchema = z.object({ revision: z.number().int().nonnegative(), hash: z.string() });
const conflictSchema = z.object({ local: cloudRecordSchema.nullable(), remote: cloudRecordSchema });
const stateSchema = z.object({
    version: z.literal(1), cursor: z.number().int().nonnegative(),
    baselines: z.record(baselineSchema), conflicts: z.record(conflictSchema), deletions: z.record(cloudRecordSchema),
});
type SyncState = z.infer<typeof stateSchema>;
export type CloudConflict = z.infer<typeof conflictSchema>;
export type CloudSyncReceipt = { pulled: number; pushed: number; conflicts: string[]; cursor: number };
const changesSchema = z.object({ cursor: z.number().int().nonnegative(), records: z.array(cloudRecordSchema) });
const uploadSchema = z.object({ id: z.string().min(1), ready: z.boolean(), upload: z.object({ url: z.string().url(), fields: z.record(z.string()) }).optional() });
const mediaSchema = z.object({ storageKey: z.string().min(1), mimeType: z.string(), url: z.string() });
const wireKey = (resource: ArchiveResource) => `v1:${archiveResourceId(resource)}`;

/** 被缺失原件中断的同步可在显式恢复文件后重试。错误中保留资源身份，不包含签名 URL。 */
export class MissingCloudMediaError extends Error {
    constructor(public resource: ArchiveResource) { super(`缺少媒体原件：${archiveResourceId(resource)}，请恢复原文件后重试`); }
}

export function createCloudData(options: {
    account: DataAccountAdapter;
    namespace: DataNamespace;
    /** 账号 request 若只解 JSON，由入口提供鉴权的二进制读取；不得缓存凭据或签名 URL。 */
    downloadMedia?: (id: string, signal: AbortSignal) => Promise<Blob>;
    /** 持久化成功后由入口刷新已 hydration 的业务 store。 */
    onApplied?: (record?: CloudRecord) => void | Promise<void>;
    /** 有延迟保存的宿主须在比较/应用远端前冲刷当前编辑。 */
    flushLocal?: () => Promise<void>;
    /** 工作台在此处暂停相应编辑并冲刷已接受写入，再调用 apply 完成最后比较与落盘。 */
    withApply?: (record: CloudRecord, apply: () => Promise<boolean>) => Promise<boolean>;
}) {
    const { account, namespace } = options;
    const storage = namespace.storage;
    const metadata = cloudMetadata(storage, namespace.userId);
    const controller = new AbortController();
    const signal = controller.signal;
    const checkpoint = () => assertDataOwner(account, namespace, signal);
    const unsubscribe = account.subscribe(() => {
        try { checkpoint(); } catch { controller.abort(); }
    });
    let running: Promise<CloudSyncReceipt> | undefined;
    let tail: Promise<unknown> = Promise.resolve();
    function serialize<T>(action: () => Promise<T>): Promise<T> {
        const next = tail.then(() => { checkpoint(); return action(); });
        tail = next.catch(() => undefined);
        return next;
    }
    async function load(): Promise<SyncState> {
        checkpoint();
        const saved = await metadata.preferences.getItem(metadata.stateKey);
        return saved === null ? { version: 1, cursor: 0, baselines: {}, conflicts: {}, deletions: {} } : stateSchema.parse(saved);
    }
    async function save(state: SyncState) { checkpoint(); await metadata.preferences.setItem(metadata.stateKey, stateSchema.parse(state)); }
    async function request<T>(path: string, body?: unknown, method = "GET") {
        checkpoint();
        const result = await account.request<T>(path, body, method, signal);
        checkpoint();
        return result;
    }
    async function current(state: SyncState) {
        await options.flushLocal?.();
        checkpoint();
        const records = new Map((await readCloudRecords(storage)).map((record) => [recordKey(record), record]));
        checkpoint();
        for (const [key, deletion] of Object.entries(state.deletions)) records.set(key, deletion);
        for (const [key, intent] of await readCloudDeletions(metadata)) records.set(key, intent.record);
        return records;
    }
    async function ensureMedia(record: CloudRecord) {
        const refs = recordResources(record);
        const available = new Map<string, { id: string; mimeType: string }>();
        for (const id of record.media) {
            const media = mediaSchema.parse(await request(`/media/${encodeURIComponent(id)}/url`));
            if (available.has(media.storageKey)) throw new Error("远端媒体标识重复");
            available.set(media.storageKey, { id, mimeType: media.mimeType });
        }
        for (const ref of refs) {
            checkpoint();
            const store = resourceStore(storage, ref);
            const existing = await store.getItem<Blob>(ref.key);
            const media = available.get(wireKey(ref)) ?? available.get(ref.key); // ca8c885 使用旧 storageKey。
            if (!media) throw new MissingCloudMediaError(ref);
            const downloaded = options.downloadMedia
                ? await options.downloadMedia(media.id, signal)
                : await request<Blob>(`/media/${encodeURIComponent(media.id)}/content`);
            checkpoint();
            if (!(downloaded instanceof Blob)) throw new Error("账号适配器需要为媒体 content 返回 Blob，或提供 downloadMedia");
            const blob = downloaded.slice(0, downloaded.size, media.mimeType);
            if (existing !== null) {
                if (!(existing instanceof Blob) || await blobSha256(existing) !== await blobSha256(blob)) throw new Error(`媒体键内容冲突：${archiveResourceId(ref)}，原件未覆盖`);
            } else {
                checkpoint();
                const latest = await store.getItem<Blob>(ref.key);
                if (latest !== null && (!(latest instanceof Blob) || await blobSha256(latest) !== await blobSha256(blob))) throw new Error(`媒体键内容冲突：${archiveResourceId(ref)}，原件未覆盖`);
                checkpoint();
                if (latest === null) await store.setItem(ref.key, blob);
            }
        }
    }
    async function uploadMedia(ref: ArchiveResource) {
        checkpoint();
        const blob = await resourceStore(storage, ref).getItem<Blob>(ref.key);
        if (!(blob instanceof Blob)) throw new MissingCloudMediaError(ref);
        const sha256 = await blobSha256(blob);
        const result = uploadSchema.parse(await request("/media/uploads", { storageKey: wireKey(ref), bytes: blob.size, mimeType: blob.type || "application/octet-stream", sha256 }, "POST"));
        if (!result.ready) {
            if (!result.upload) throw new Error("媒体上传契约缺少上传地址");
            const url = new URL(result.upload.url);
            if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("媒体上传地址无效");
            const body = new FormData();
            for (const [key, value] of Object.entries(result.upload.fields)) body.append(key, value);
            body.append("file", blob);
            checkpoint();
            const response = await fetch(url, {
                method: "POST", body, signal, credentials: "omit", referrerPolicy: "no-referrer",
                headers: storage.cloudSync ? { "X-Canvas-Account": encodeURIComponent(namespace.userId!) } : undefined,
            });
            if (!response.ok) throw new Error("媒体上传失败，原件已保留");
            await request(`/media/${encodeURIComponent(result.id)}/complete`, {}, "POST");
        }
        return result.id;
    }
    async function run(): Promise<CloudSyncReceipt> {
        if (namespace.userId === null) throw new Error("访客空间不进行账号云同步");
        const state = await load();
        const receipt: CloudSyncReceipt = { pulled: 0, pushed: 0, conflicts: [], cursor: state.cursor };
        // 必须完成拉取与冲突持久化后才能开始任何上传，不从清单缺项推导删除。
        const changes = changesSchema.parse(await request(`/sync/changes?cursor=${state.cursor}`));
        if (changes.cursor < state.cursor || changes.records.some((record) => record.revision <= state.cursor || record.revision > changes.cursor)) throw new Error("云同步游标无效");
        for (const input of changes.records) {
            const remote = portableRecord(input);
            const key = recordKey(remote), hash = recordHash(remote);
            const base = state.baselines[key];
            if (base && base.revision >= remote.revision) continue;
            const local = (await current(state)).get(key) ?? null;
            const deletion = (await readCloudDeletions(metadata)).get(key);
            if (state.conflicts[key] || (local && recordHash(local) !== hash && (!base || recordHash(local) !== base.hash))) {
                state.conflicts[key] = { local, remote };
            } else {
                // 下载期间编辑也不能被覆盖。
                await ensureMedia(remote);
                const apply = async () => {
                    const latest = (await current(state)).get(key) ?? null;
                    if ((latest ? recordHash(latest) : null) !== (local ? recordHash(local) : null)) return false;
                    checkpoint();
                    await applyCloudRecord(storage, remote);
                    delete state.deletions[key];
                    if (deletion) await acknowledgeCloudDeletion(metadata, key, deletion.operationId);
                    checkpoint();
                    await options.onApplied?.(remote);
                    return true;
                };
                const applied = options.withApply ? await options.withApply(remote, apply) : await apply();
                if (applied) receipt.pulled++;
                else state.conflicts[key] = { local: (await current(state)).get(key) ?? null, remote };
            }
            state.baselines[key] = { revision: remote.revision, hash };
            await save(state);
        }
        state.cursor = changes.cursor;
        const refreshed = await current(state);
        for (const [key, conflict] of Object.entries(state.conflicts)) conflict.local = refreshed.get(key) ?? null;
        await save(state);
        for (const [key, record] of await current(state)) {
            if (state.conflicts[key]) continue;
            const base = state.baselines[key], hash = recordHash(record);
            const deletion = (await readCloudDeletions(metadata)).get(key);
            // 删除意图可能已落盘而本地删除失败；不能确认云删除后又上传残留旧记录。
            if (record.deleted && (await readCloudRecords(storage)).some((local) => recordKey(local) === key)) throw new Error("本地删除尚未完成，请重试该记录的删除后同步");
            if (base?.hash === hash) {
                if (record.deleted && deletion) await acknowledgeCloudDeletion(metadata, key, deletion.operationId);
                continue;
            }
            const media: string[] = [];
            for (const ref of recordResources(record)) media.push(await uploadMedia(ref));
            // 先重读，避免上传原件时用户已删改的旧快照再次写入云端。
            const latest = (await current(state)).get(key);
            if (!latest || recordHash(latest) !== hash) continue;
            try {
                const result = z.object({ revision: z.number().int().positive() }).parse(await request("/sync/records", { ...record, media, baseRevision: base?.revision ?? 0 }, "POST"));
                state.baselines[key] = { revision: result.revision, hash };
                if (record.deleted) delete state.deletions[key];
                if (record.deleted && deletion) await acknowledgeCloudDeletion(metadata, key, deletion.operationId);
                await save(state);
                receipt.pushed++;
            } catch (error) {
                if ((error as { status?: number })?.status !== 409) throw error;
                // 保留本地值；下一次先拉取冲突的新 revision，再由用户明确选择。
                throw new Error("云端记录已变化，本地已保留，请再次同步拉取冲突");
            }
        }
        receipt.cursor = state.cursor;
        receipt.conflicts = Object.keys(state.conflicts);
        return receipt;
    }
    return {
        syncNow() {
            if (!running) running = serialize(run).finally(() => { running = undefined; });
            return running;
        },
        /** 仅在用户明确删除该记录时调用；普通本地缺项永远不会进入此队列。 */
        deleteRecord(domain: CloudDomain, id: string) {
            return serialize(async () => {
                await load();
                await options.flushLocal?.();
                const record = portableRecord({ domain, id, revision: 0, deleted: true, data: null, media: [] });
                const apply = async () => {
                    checkpoint();
                    await stageCloudDeletion(metadata, domain, id);
                    await applyCloudRecord(storage, record);
                    checkpoint();
                    await options.onApplied?.(record);
                    return true;
                };
                const applied = options.withApply ? await options.withApply(record, apply) : await apply();
                if (!applied) throw new Error("记录仍在编辑或生成，请完成后删除");
            });
        },
        getConflicts: () => serialize(async () => structuredClone((await load()).conflicts)),
        resolveConflict(key: string, choice: "local" | "remote") {
            return serialize(async () => {
                const state = await load(), conflict = state.conflicts[key];
                if (!conflict) throw new Error("冲突已处理，请重新加载");
                if (choice === "remote") {
                    const deletion = (await readCloudDeletions(metadata)).get(key);
                    // 比较当前值，用户解决冲突期间的新编辑必须重新确认。
                    const before = (await current(state)).get(key) ?? null;
                    if ((before ? recordHash(before) : null) !== (conflict.local ? recordHash(conflict.local) : null)) throw new Error("本地内容已编辑，请重新同步后确认冲突");
                    await ensureMedia(conflict.remote);
                    const apply = async () => {
                        const latest = (await current(state)).get(key) ?? null;
                        if ((latest ? recordHash(latest) : null) !== (before ? recordHash(before) : null)) return false;
                        checkpoint();
                        await applyCloudRecord(storage, conflict.remote);
                        checkpoint();
                        await options.onApplied?.(conflict.remote);
                        delete state.deletions[key];
                        if (deletion) await acknowledgeCloudDeletion(metadata, key, deletion.operationId);
                        return true;
                    };
                    const applied = options.withApply ? await options.withApply(conflict.remote, apply) : await apply();
                    if (!applied) throw new Error("本地仍在编辑或生成，请重新同步后确认冲突");
                } else if (!(await current(state)).has(key)) {
                    throw new Error("本地缺项不能代表删除，请明确调用 deleteRecord");
                }
                delete state.conflicts[key];
                await save(state);
            });
        },
        restoreMedia(resource: ArchiveResource, blob: Blob) {
            return serialize(async () => {
                archiveResourceSchema.parse(resource);
                if (!(blob instanceof Blob)) throw new Error("请选择媒体原文件");
                const store = resourceStore(storage, resource), existing = await store.getItem<Blob>(resource.key);
                if (existing !== null && (!(existing instanceof Blob) || await blobSha256(existing) !== await blobSha256(blob))) throw new Error("该资源键已有其他内容，未覆盖原件");
                checkpoint();
                if (existing === null) await store.setItem(resource.key, blob);
            });
        },
        async dispose() {
            controller.abort(); unsubscribe();
            await tail;
        },
    };
}
