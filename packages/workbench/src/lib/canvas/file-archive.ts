import { nanoid } from "nanoid";
import { toast } from "sonner";
import type { ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { assetSchema, defaultAssetFolderId, modelViewSchema } from "@infinite-canvas/shared/sync-records";
import { blobSha256 } from "@infinite-canvas/shared/utils/sha256";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { readMediaBlob } from "@workbench/services/file-storage";
import { linkExisting } from "@workbench/services/projects/assets";
import { loadProjects, ownerOf } from "@workbench/stores/use-creative-project-store";
import { commitFileArchive, useAssetStore, waitForAssetLibrary, type Asset } from "@workbench/stores/use-asset-store";

type FileAsset = Extract<Asset, { kind: "cad" | "sketchup" | "psd" }>;
type Version = { fingerprint?: string; title: string; kind: FileAsset["kind"]; data: FileAsset["data"] };
const saving = new Map<string, Promise<boolean>>();

/** 同槽位排队，保证较早开始的编码不会最后覆盖新版本。 */
export function archiveFile(canvasId: string, nodeId: string, slotId: string, prepare: (previous?: FileAsset) => Promise<Version | undefined>) {
    const archiveId = JSON.stringify([canvasId, nodeId, slotId]);
    const task = (saving.get(archiveId) ?? Promise.resolve()).then(async () => {
        await Promise.all([loadProjects(), waitForAssetLibrary()]);
        if (!useAssetStore.getState().hydrated) throw new Error("无法读取资产库");
        const project = ownerOf(`canvas:${canvasId}`);
        const find = () => useAssetStore.getState().assets.find((a): a is FileAsset =>
            (a.kind === "psd" || a.kind === "cad" || a.kind === "sketchup") && a.metadata?.archiveId === archiveId);
        const previous = find();
        const version = await prepare(previous);
        if (!version) return true;
        const current = find();
        if (previous && !current) return false;
        const now = new Date().toISOString();
        const next = assetSchema.parse({
            id: nanoid(), createdAt: now, source: "画布", folderId: project?.defaultFolder ?? defaultAssetFolderId,
            ...current, ...version, title: current?.title ?? version.title, updatedAt: now, coverUrl: "",
            metadata: { ...current?.metadata, archiveId, nodeId, source: "canvas", ...(version.fingerprint && { fingerprint: version.fingerprint }) },
        });
        await commitFileArchive(next, current);
        if (project) await linkExisting(project, next.id);
        return true;
    }).catch(error => {
        console.error("[assets] archive", error);
        toast.error("画布内容已保留，文件归档失败，请重新保存。", workbenchMessageOptions.error);
        return false;
    }).finally(() => { if (saving.get(archiveId) === task) saving.delete(archiveId); });
    saving.set(archiveId, task);
    return task;
}

export function archivePluginFile(canvasId: string, node: ReadonlyCanvasNode) {
    const meta = node.metadata;
    if (!meta?.storageKey || (node.type !== "cadcraft:drawing" && node.type !== "sketchup-viewer:model")) return;
    const coverKey = meta.storageKey;
    const cad = node.type === "cadcraft:drawing";
    const view = meta.sketchupView as { slot: string; name: string } | undefined;
    const original = meta.attachments?.find(file => file.slot === (cad ? meta.cadSlot : view?.slot));
    const title = String(cad ? meta.cadName : view?.name);
    return archiveFile(canvasId, node.id, "", async previous => {
        if (!original) throw new Error("节点缺少原件");
        const storageKey = original.storageKey;
        const stored = previous?.data.storageKey === storageKey ? previous.data : undefined;
        const file = stored ? undefined : await readMediaBlob(storageKey, undefined);
        const sha256 = stored?.sha256 ?? (file && await blobSha256(file));
        const data = { storageKey, sha256, bytes: stored?.bytes ?? file!.size, mimeType: stored?.mimeType || file?.type || "application/octet-stream", width: 0, height: 0, coverKey };
        if (cad) {
            if (!previous && sha256 && sha256 === meta.assetOriginHash) return;
            return { kind: "cad", title, data: { ...data, format: "dxf" } };
        }
        return { kind: "sketchup", title, data: { ...data, format: /\.glb$/i.test(title) ? "glb" : "skp", view: modelViewSchema.parse(view) } };
    });
}
