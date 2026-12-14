import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { blobSha256 } from "@infinite-canvas/shared/utils/sha256";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { flushAssetWrites, findMediaAssetBySha256, useAssetStore, type Asset } from "@workbench/stores/use-asset-store";
import { storage } from "@workbench/services/storage/runtime";
import { mediaBlobMetadata, uploadMediaFile } from "./file-storage";
import { imageBlobDimensions, resolveImageInput, saveImageBlob, uploadImage, type UploadedImage } from "./image-storage";

type MediaKind = "image" | "video" | "audio";
type AssetDetails = Pick<Asset, "title" | "source" | "note"> & Partial<Pick<Asset, "coverUrl" | "metadata" | "folderId">>;

const pendingLocalUploads = new Map<string, Promise<string>>();
const legacyAssetHashes = new Map<string, Promise<string | null>>();

async function localMediaData(file: Blob, kind: MediaKind, signal?: AbortSignal) {
    const meta = kind === "image" ? await imageBlobDimensions(file, signal) : await mediaBlobMetadata(file, signal);
    signal?.throwIfAborted();
    const mimeType = kind === "image" ? (file.type.startsWith("image/") ? file.type : "") : file.type || "application/octet-stream";
    return { width: meta.width ?? 0, height: meta.height ?? 0, mimeType, bytes: file.size };
}

function localMediaStore(kind: MediaKind) {
    return kind === "image" ? storage.images : storage.media;
}

function storedAssetHash(kind: MediaKind, storageKey: string) {
    const cacheKey = `${kind}:${storageKey}`;
    const cached = legacyAssetHashes.get(cacheKey);
    if (cached) return cached;
    const task = localMediaStore(kind).getItem<Blob>(storageKey)
        .then((blob) => blob ? blobSha256(blob) : null)
        .catch(() => null)
        .finally(() => { if (legacyAssetHashes.get(cacheKey) === task) legacyAssetHashes.delete(cacheKey); });
    legacyAssetHashes.set(cacheKey, task);
    return task;
}

async function findExistingLocalAsset(kind: MediaKind, file: Blob, sha256: string, signal?: AbortSignal) {
    const known = findMediaAssetBySha256(kind, sha256);
    if (known) return known;
    const candidates = useAssetStore.getState().assets.filter((asset) => asset.kind === kind && !asset.data.sha256 && asset.data.storageKey && asset.data.bytes === file.size);
    for (const candidate of candidates) {
        signal?.throwIfAborted();
        if (await storedAssetHash(kind, candidate.data.storageKey!) === sha256) return candidate;
    }
    return undefined;
}

async function saveLocalMediaAsset(file: Blob, kind: MediaKind, details: AssetDetails, signal: AbortSignal | undefined, sha256: string) {
    const key = `${kind}:${sha256}`;
    const pending = pendingLocalUploads.get(key);
    if (pending) {
        const id = await pending;
        signal?.throwIfAborted();
        return id;
    }
    const task = saveLocalMediaAssetOnce(file, kind, details, signal, sha256).finally(() => {
        if (pendingLocalUploads.get(key) === task) pendingLocalUploads.delete(key);
    });
    pendingLocalUploads.set(key, task);
    return task;
}

async function saveLocalMediaAssetOnce(file: Blob, kind: MediaKind, details: AssetDetails, signal: AbortSignal | undefined, sha256: string) {
    signal?.throwIfAborted();
    const existing = await findExistingLocalAsset(kind, file, sha256, signal);
    if (existing) return existing.id;
    const { storageKey, width = 0, height = 0, mimeType, bytes } = kind === "image"
        ? { ...await localMediaData(file, kind, signal), storageKey: await saveImageBlob(file) }
        : await uploadMediaFile(file, kind, signal);
    signal?.throwIfAborted();
    return useAssetStore.getState().addAsset({ coverUrl: "", ...details, kind, data: { width, height, mimeType, bytes, storageKey, sha256 } });
}

export async function saveMediaAsset(source: Blob | string | null, kind: MediaKind, details: AssetDetails, signal?: AbortSignal, target?: Asset): Promise<string> {
    signal?.throwIfAborted();
    let data: Asset["data"];
    if (source === null) {
        if (!target || target.kind !== kind) throw new PluginError("PLUGIN_NOT_FOUND");
        data = target.data;
    } else if (kind === "image") {
        const input = typeof source === "string" ? await resolveImageInput(source, { signal }) : { blob: source };
        if ("blob" in input) {
            const sha256 = await blobSha256(input.blob);
            if (!target) return saveLocalMediaAsset(input.blob, kind, details, signal, sha256);
            const meta = await localMediaData(input.blob, kind, signal);
            data = { ...meta, storageKey: await saveImageBlob(input.blob), sha256 };
        } else {
            const image: UploadedImage = "external" in input ? input.external : await uploadImage(input.url, { signal });
            data = { dataUrl: image.url, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType };
        }
    } else if (typeof source === "string") {
        const media = await uploadMediaFile(source, kind, signal);
        data = { url: media.url, storageKey: media.storageKey, width: media.width || 0, height: media.height || 0, bytes: media.bytes, mimeType: media.mimeType };
    } else {
        const sha256 = await blobSha256(source);
        if (!target) return saveLocalMediaAsset(source, kind, details, signal, sha256);
        const media = await uploadMediaFile(source, kind, signal);
        data = { storageKey: media.storageKey, width: media.width ?? 0, height: media.height ?? 0, mimeType: media.mimeType, bytes: media.bytes, sha256 };
    }
    signal?.throwIfAborted();
    const store = useAssetStore.getState();
    const next = { coverUrl: "", ...details, kind, data };
    if (!target) return store.addAsset(next);
    if (!store.assets.includes(target)) throw new PluginError("PLUGIN_CONFLICT");
    store.updateAsset(target.id, next);
    return target.id;
}

export const assetAccept = "image/*,video/*,audio/*,.dxf,.skp,.glb,.psd";

export async function uploadAssetFile(file: File, details: AssetDetails, signal: AbortSignal) {
    const format = file.name.split(".").pop()?.toLowerCase();
    const kind = format === "dxf" ? "cad" : format === "skp" || format === "glb" ? "sketchup" : format === "psd" ? "psd" : null;
    if (!kind) {
        const media = file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video" : file.type.startsWith("audio/") ? "audio" : null;
        if (!media || format === "dwg") return;
        const id = await saveMediaAsset(file, media, details, signal);
        await flushAssetWrites();
        return id;
    }
    const sha256 = await blobSha256(file);
    signal.throwIfAborted();
    const existing = useAssetStore.getState().assets.find(a => a.kind === kind && a.data.sha256 === sha256 && a.data.format === format && !a.metadata?.archiveId);
    if (existing) return existing.id;
    const { storageKey, bytes, mimeType } = await uploadMediaFile(file, kind, signal);
    signal.throwIfAborted();
    let preview: { width: number; height: number; coverKey?: string } = { width: 0, height: 0 };
    if (kind === "psd") {
        try { preview = await (await import("@workbench/lib/canvas/psd-asset")).psdCover(file, signal); }
        catch {
            signal.throwIfAborted();
            toast.warning("无法解析 PSD 预览，仅保存原件。", workbenchMessageOptions.warning);
        }
    }
    signal.throwIfAborted();
    const id = useAssetStore.getState().addAsset({ coverUrl: "", ...details, kind,
        data: { storageKey, bytes, mimeType, sha256, ...preview, format: format! as "dxf" | "skp" | "glb" | "psd" } });
    await flushAssetWrites();
    return id;
}
