import { ChevronLeft, ChevronRight } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import type { ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { CanvasNodeType } from "@infinite-canvas/shared/canvas/schema/canvas";
import { CanvasDialog } from "@workbench/components/canvas/canvas-dialog";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { loadImagePreview, previewUrlFor, readImageBlob } from "@workbench/services/image-storage";
import { useThemeStore } from "@workbench/stores/use-theme-store";

type PreviewItem = { storageKey?: string; url?: string };
export type ImagePreviewRecord = {
    id: string;
    title: string;
    items: PreviewItem[];
    start: number;
    signal: AbortSignal;
    close: () => void;
};

export function previewSlots(node: ReadonlyCanvasNode) {
    const images = node.metadata?.images;
    if (node.type !== CanvasNodeType.Image || !images || images.length < 2) return;
    const primary = node.metadata?.primaryImageId ?? images[0].id;
    return images.filter(image => image.status !== "loading" && image.status !== "error" && (image.storageKey || image.content))
        .sort((a, b) => Number(b.id === primary) - Number(a.id === primary));
}

export function CanvasImagePreview({ preview }: { preview: ImagePreviewRecord }) {
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const [index, setIndex] = useState(preview.start);
    const [cache] = useState(() => new Map<PreviewItem, string>());
    useLayoutEffect(() => () => {
        for (const url of cache.values()) URL.revokeObjectURL(url);
        cache.clear();
    }, [cache]);
    const count = preview.items.length;
    const move = (delta: number) => setIndex(current => (current + delta + count) % count);
    const buttonClass = "grid size-10 shrink-0 place-items-center rounded-md hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/10";
    return <CanvasDialog title="图片详情" open closeOnOverlayClick onClose={preview.close} onKeyDown={event => {
        if (count < 2 || event.altKey || event.ctrlKey || event.metaKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        move(event.key === "ArrowLeft" ? -1 : 1);
    }}>
        {count > 1 && <span role="status" className="absolute inset-x-0 top-5 mx-auto w-fit text-sm leading-6 tabular-nums" style={{ color: theme.node.muted }}>{index + 1} / {count}</span>}
        <div className={count > 1 ? "flex h-[min(80dvh,calc(100dvh-6rem))] w-[min(88vw,calc(100vw-4rem))] items-center gap-1" : "flex max-h-[80dvh] items-center justify-center"} style={{ color: theme.toolbar.activeText }}>
            {count > 1 && <button type="button" className={buttonClass} aria-label="上一张" title="上一张（←）" onClick={() => move(-1)}><ChevronLeft /></button>}
            <div className={count > 1 ? "flex h-full min-w-0 flex-1 items-center justify-center" : "max-w-full"}>
                <PreviewImage key={index} item={preview.items[index]} title={preview.title} cache={cache} signal={preview.signal} />
            </div>
            {count > 1 && <button type="button" className={buttonClass} aria-label="下一张" title="下一张（→）" onClick={() => move(1)}><ChevronRight /></button>}
        </div>
    </CanvasDialog>;
}

function PreviewImage({ item, title, cache, signal }: { item: PreviewItem; title: string; cache: Map<PreviewItem, string>; signal: AbortSignal }) {
    const [src, setSrc] = useState(() => cache.get(item) ?? previewUrlFor(item.storageKey));
    const [failed, setFailed] = useState(false);
    useLayoutEffect(() => {
        if (cache.has(item)) return;
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        // 只取已有缩略图，不为预览重复读取原图来补建缩略图。
        if (item.storageKey && !previewUrlFor(item.storageKey)) {
            void loadImagePreview(item.storageKey, async () => undefined).then(url => {
                if (url && !active.aborted && !cache.has(item)) setSrc(url);
            }).catch(() => {});
        }
        void readImageBlob(item.storageKey, item.url, { signal: active }).then(blob => {
            if (active.aborted) return;
            const url = URL.createObjectURL(blob);
            cache.set(item, url);
            setSrc(url);
        }).catch(() => { if (!active.aborted) setFailed(true); });
        return () => controller.abort();
    }, [item, cache, signal]);

    if (failed) return <span role="status" className="p-6 text-sm">这张图片暂时无法读取。</span>;
    if (!src) return <span role="status" className="p-6 text-sm">正在读取图片…</span>;
    return <img src={src} alt={title} draggable={false} className="max-h-[min(80dvh,calc(100dvh-6rem))] max-w-full object-contain" onError={() => {
        if (cache.get(item) === src) setFailed(true);
        else setSrc(current => current === src ? undefined : current);
    }} />;
}
