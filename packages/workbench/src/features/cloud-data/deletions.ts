import { z } from "zod";
import { nanoid } from "nanoid";
import type { StorageAdapter, StorageCollection } from "@infinite-canvas/shared/storage";
import { getBrowserDataNamespace } from "@workbench/utils/indexed-db";
import { cloudRecordSchema, recordKey, type CloudDomain } from "./records";
import { getCloudWeb } from "@workbench/services/cloud/runtime";

export function cloudMetadata(storage: StorageAdapter, userId: string | null) {
    const scope = storage.cloudSync ? `cloud-data:${encodeURIComponent(userId ?? "")}:` : "cloud-data:";
    return { preferences: storage.cloudSync ?? storage.preferences, prefix: scope + "delete:", stateKey: scope + "v1" };
}
type Metadata = ReturnType<typeof cloudMetadata>;
const intentSchema = z.object({ operationId: z.string().min(1), record: cloudRecordSchema });
export type CloudDeletionIntent = z.infer<typeof intentSchema>;
const queues = new WeakMap<StorageCollection, Promise<unknown>>();

function serialize<T>(preferences: StorageCollection, action: () => Promise<T>) {
    const next = (queues.get(preferences) ?? Promise.resolve()).catch(() => {}).then(action);
    queues.set(preferences, next);
    return next;
}

/** 只在显式用户动作调用；与同步 cursor/基线分开，避免同步保存覆盖并发删除意图。 */
export function stageCloudDeletion({ preferences, prefix }: Metadata, domain: CloudDomain, id: string) {
    return serialize(preferences, async () => {
        const record = cloudRecordSchema.parse({ domain, id, revision: 0, deleted: true, data: null, media: [] });
        await preferences.setItem(prefix + recordKey(record), { operationId: nanoid(), record });
    });
}

/** 操作发起时绑定账号，排队等待本地写入时可能已切换账号。 */
export function prepareCloudDeletion(storage: StorageAdapter, domain: CloudDomain, id: string) {
    const userId = storage.cloudSync ? getCloudWeb()?.getSession().userId : getBrowserDataNamespace()?.userId;
    if (!userId) return () => Promise.resolve();
    const metadata = cloudMetadata(storage, userId);
    return () => stageCloudDeletion(metadata, domain, id);
}

export function readCloudDeletions({ preferences, prefix }: Metadata) {
    return serialize(preferences, async () => {
        const result = new Map<string, CloudDeletionIntent>();
        await preferences.iterate<unknown, void>((value, key) => {
            if (!key.startsWith(prefix)) return;
            const intent = intentSchema.parse(value);
            if (!intent.record.deleted || prefix + recordKey(intent.record) !== key) throw new Error("云删除意图格式无效");
            result.set(recordKey(intent.record), intent);
        });
        return result;
    });
}

export function acknowledgeCloudDeletion({ preferences, prefix }: Metadata, key: string, operationId: string) {
    return serialize(preferences, async () => {
        const current = await preferences.getItem<CloudDeletionIntent>(prefix + key);
        if (current?.operationId === operationId) await preferences.removeItem(prefix + key);
    });
}
