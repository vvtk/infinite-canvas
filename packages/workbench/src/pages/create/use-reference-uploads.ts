import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { CreativeProject } from "@infinite-canvas/shared/creative-project";
import { blobSha256 } from "@infinite-canvas/shared/utils/sha256";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { saveMediaAsset } from "@workbench/services/asset-upload";
import { linkExisting } from "@workbench/services/projects/assets";
import { findMediaAssetBySha256, flushAssetWrites, useAssetStore, waitForAssetLibrary } from "@workbench/stores/use-asset-store";
import type { ReferenceImage } from "@workbench/types/image";
import { assetReference, referenceSource } from "./create-agent-images";

type Upload = { file: File; reference: ReferenceImage & { url: string } };

export function useReferenceUploads() {
    const [uploads, setUploads] = useState(new Map<string, Upload>());
    const urls = useRef(new Set<string>());
    const task = useRef<AbortController | null>(null);
    const [busy, setBusy] = useState("");
    useEffect(() => {
        const temporary = urls.current;
        return () => {
            task.current?.abort();
            for (const url of temporary) URL.revokeObjectURL(url);
            temporary.clear();
        };
    }, []);

    async function stage(files: File[], append: (references: ReferenceImage[]) => void) {
        if (task.current || !files.length) return;
        const controller = new AbortController();
        task.current = controller;
        setBusy("读取中…");
        try {
            const next = new Map(uploads);
            const pending: ReferenceImage[] = [];
            for (const file of files) {
                if (!file.type.startsWith("image/")) continue;
                const hash = await blobSha256(file);
                controller.signal.throwIfAborted();
                const id = `local:${hash}`;
                const staged = next.get(id);
                if (staged) {
                    pending.push(staged.reference);
                    continue;
                }
                // 对已入库的原件沿用存储键，跨来源勾选时立即去重。临时 URL 仅在弹窗中使用。
                const existing = findMediaAssetBySha256("image", hash);
                const storageKey = existing?.kind === "image" ? existing.data.storageKey : undefined;
                const url = URL.createObjectURL(file);
                urls.current.add(url);
                const reference = { id, name: file.name, type: file.type, url, storageKey };
                next.set(id, { file, reference });
                pending.push(reference);
            }
            setUploads(next);
            if (pending.length) append(pending);
            else toast.error("请选择图片文件。", workbenchMessageOptions.error);
        } catch {
            if (!controller.signal.aborted) toast.error("图片读取失败，请重新选择。", workbenchMessageOptions.error);
        } finally {
            task.current = null;
            setBusy("");
        }
    }

    async function save(selected: ReferenceImage[], project: CreativeProject | undefined, confirm: (references: ReferenceImage[]) => void) {
        if (task.current) return;
        if (!selected.some(ref => uploads.has(ref.id))) return confirm(selected);
        const controller = new AbortController();
        task.current = controller;
        const { signal } = controller;
        setBusy("保存中…");
        try {
            await waitForAssetLibrary();
            if (!useAssetStore.getState().hydrated) throw new Error("资产库不可用");
            const saved = new Map<string, ReferenceImage>();
            for (let ref of selected) {
                const upload = uploads.get(ref.id);
                if (upload) {
                    const id = await saveMediaAsset(upload.file, "image", { title: ref.name, folderId: project?.defaultFolder, source: "参考图" }, signal);
                    await flushAssetWrites();
                    signal.throwIfAborted();
                    const asset = useAssetStore.getState().assets.find(item => item.id === id);
                    if (asset?.kind !== "image") throw new Error("找不到图片");
                    if (project) await linkExisting(project, id);
                    ref = assetReference(asset);
                }
                const key = referenceSource(ref) || ref.id;
                if (!saved.has(key)) saved.set(key, ref);
            }
            signal.throwIfAborted();
            confirm([...saved.values()]);
        } catch {
            if (!signal.aborted) toast.error("参考图未更新，部分图片可能已保存到资产库，请重试。", workbenchMessageOptions.error);
        } finally {
            task.current = null;
            setBusy("");
        }
    }
    return { busy, stage, save, uploads };
}
