import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { documentMime, validateDocument } from "@infinite-canvas/shared/agent-document";
import { documentDraft, saveDocument } from "@workbench/services/agent/documents";
import { nanoid } from "nanoid";
import { imageBlobDimensions, readImageBlob, saveImageBlob } from "@workbench/services/image-storage";
import type { ReferenceImage } from "@workbench/types/image";
import { registerProjectAsset } from "@workbench/services/projects/assets";

export function useReferenceImages(limit?: number, options?: { documents?: boolean; registerAssets?: boolean; creativeProjectId?: string }) {
    const [references, display] = useState<ReferenceImage[]>([]);
    const current = useRef(references);
    const maxImages = useRef(limit);
    maxImages.current = limit;
    const fits = (count: number) => maxImages.current === undefined || count <= maxImages.current;
    const warnLimit = () => toast.warning(`此调用脚本最多支持 ${maxImages.current} 张参考图，请先移除多余图片。`, workbenchMessageOptions.warning);
    const history = useRef<AbortController | null>(null);
    useEffect(() => () => history.current?.abort(), []);
    const setReferences = useCallback((update: SetStateAction<ReferenceImage[]>) => {
        current.current = typeof update === "function" ? update(current.current) : update;
        display(current.current);
    }, []);

    /** 本地文件写入新键后成为参考图，已有图片沿用原键。 */
    async function saveReferences(inputs: (ReferenceImage | File)[], signal: AbortSignal) {
        const items = await Promise.all(inputs.map(async (input): Promise<ReferenceImage> => {
            if (!(input instanceof File)) return input;
            if (options?.documents && documentMime(input.name)) return documentDraft(await saveDocument(input));
            const { width, height } = await imageBlobDimensions(input, signal);
            signal.throwIfAborted();
            const storageKey = await saveImageBlob(input);
            if (options?.registerAssets) await registerProjectAsset({ kind: "image", storageKey, width, height, bytes: input.size, mimeType: input.type || "image/png", title: input.name, source: "参考图" }, { creativeProjectId: options.creativeProjectId })
                .catch((error) => console.error("[assets] register reference image", error));
            return { id: nanoid(), name: input.name, type: input.type, storageKey };
        }));
        signal.throwIfAborted();
        return items;
    }

    function readReference(item: ReferenceImage, signal: AbortSignal) {
        return readImageBlob(item.storageKey, item.url || item.dataUrl, { signal });
    }


    async function acceptReferences(items: ReferenceImage[], signal: AbortSignal, mode: "append" | "replace", expected?: ReferenceImage[]) {
        if (signal.aborted || (expected && expected !== current.current)) return false;
        if (mode === "replace") {
            history.current?.abort();
            history.current = new AbortController();
            signal = AbortSignal.any([signal, history.current.signal]);
        }
        const before = current.current;
        const fitsSelection = () => fits((mode === "append" ? current.current.length : 0) + items.length);
        try {
            if (fitsSelection()) {
                const saved = await saveReferences(items, signal);
                const valid = !signal.aborted && (mode !== "replace" || before === current.current);
                if (valid && fitsSelection()) {
                    setReferences(mode === "append" ? [...current.current, ...saved] : saved);
                    return true;
                }
                if (!valid) return false;
            }
            warnLimit();
        } catch (error) {
            if (!signal.aborted) {
                console.error("[references] accept images", error);
                toast.error("参考图片暂时无法添加，请检查原图后重试。", workbenchMessageOptions.error);
            }
        }
        return false;
    }

    async function add(files: File[], signal: AbortSignal) {
        signal.throwIfAborted();
        if (!fits(current.current.length + files.length)) { warnLimit(); return 0; }
        const saved = await saveReferences(files, signal);
        if (!fits(current.current.length + saved.length)) { warnLimit(); return 0; }
        if (saved.length) setReferences([...current.current, ...saved]);
        return saved.length;
    }

    async function addReferenceFiles(files: File[], signal: AbortSignal) {
        try {
            const inputs = files.filter(file => {
                if (!options?.documents) return file.type.startsWith("image/");
                if (file.type.startsWith("image/") && !documentMime(file.name)) return true;
                try { validateDocument(file.name, file.size); return true; }
                catch (error) { toast.error((error as Error).message); return false; }
            });
            const count = await add(inputs, signal);
            if (count && !inputs.some(file => documentMime(file.name)) && options?.registerAssets && !signal.aborted) toast.success(`已添加 ${count} 张参考图，可在「我的资产」查看`, workbenchMessageOptions.success);
        } catch (error) { if (!signal.aborted) toast.error("附件未能添加，请确认可以读取并保存文件。", workbenchMessageOptions.error); }
    }

    async function pasteReferenceImages(signal: AbortSignal) {
        try {
            const items = await navigator.clipboard.read();
            const blobs = await Promise.all(items.flatMap((item) => item.types.filter((type) => type.startsWith("image/")).map((type) => item.getType(type))));
            signal.throwIfAborted();
            if (!blobs.length) { toast.error("剪切板里的图片无法读取，请点击 + 添加图片", workbenchMessageOptions.error); return; }
            const files = blobs.map((blob, index) => new File([blob], `clipboard-${index + 1}.png`, { type: blob.type }));
            const count = await add(files, signal);
            if (count && !signal.aborted) toast.success(options?.registerAssets ? `已读取 ${count} 张参考图，可在「我的资产」查看` : `已读取 ${count} 张参考图`, workbenchMessageOptions.success);
        } catch (error) { if (!signal.aborted) toast.error("剪切板图片未能添加，请确认可以读取并保存文件。", workbenchMessageOptions.error); }
    }
    return { references, setReferences, acceptReferences, addReferenceFiles, pasteReferenceImages, readReference };
}
