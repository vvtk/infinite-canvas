import { Copy, FolderPlus, X, ZoomIn } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";

import { ImagePreviewGroup } from "@workbench/components/ui/image-preview-group";

import { formatPromptDate, type Prompt } from "@workbench/services/api/prompts";

function PromptImageGallery({ prompt }: { prompt: Prompt }) {
    const [selected, setSelected] = useState(0);
    const [previewOpen, setPreviewOpen] = useState(false);
    const thumbnails = useRef<HTMLDivElement>(null);
    const urls = [...new Set([prompt.coverUrl, ...prompt.referenceImageUrls].filter((url): url is string => Boolean(url)))];
    const current = Math.min(selected, Math.max(0, urls.length - 1));
    useEffect(() => {
        const strip = thumbnails.current;
        const thumbnail = strip?.children.item(current);
        if (!strip || !thumbnail) return;
        const bounds = strip.getBoundingClientRect();
        const image = thumbnail.getBoundingClientRect();
        if (image.left < bounds.left) strip.scrollLeft += image.left - bounds.left;
        else if (image.right > bounds.right) strip.scrollLeft += image.right - bounds.right;
    }, [current]);
    if (!urls.length) return null;
    return <div role="group" aria-label="提示词图片图集" className="mb-4 min-w-0 space-y-2">
        <button type="button" aria-label="放大查看图片" aria-haspopup="dialog" className="group relative block h-[min(38dvh,23rem)] w-full cursor-zoom-in overflow-hidden rounded-lg bg-muted focus-visible:outline-2" onClick={() => setPreviewOpen(true)}>
            <img src={urls[current]} alt={`${prompt.title} · ${current + 1}`} className="h-full w-full object-contain" draggable={false} />
            <span aria-hidden className="absolute right-2 bottom-2 rounded-md bg-black/65 p-2 text-white"><ZoomIn className="size-4" /></span>
        </button>
        {urls.length > 1 && <div ref={thumbnails} role="group" aria-label="选择图片" className="thin-scrollbar flex gap-2 overflow-x-auto p-1">
            {urls.map((src, index) => <button key={src} type="button" aria-label={`查看第 ${index + 1} 张，共 ${urls.length} 张`} aria-pressed={index === current} className={`size-14 shrink-0 overflow-hidden rounded-md border-2 bg-muted p-0.5 focus-visible:outline-2 sm:size-16 ${index === current ? "border-primary" : "border-transparent hover:border-muted-foreground/50"}`} onClick={() => setSelected(index)}>
                <img src={src} alt="" className="h-full w-full object-contain" loading="lazy" draggable={false} />
            </button>)}
        </div>}
        <ImagePreviewGroup items={urls.map((src, index) => ({ src, alt: `${prompt.title} · ${index + 1}` }))} current={current} open={previewOpen} onChange={setSelected} onOpenChange={setPreviewOpen} />
    </div>;
}

type PromptDetailDialogProps = {
    prompt: Prompt | null;
    onClose: () => void;
    onCopy: (prompt: string) => void;
    onSaveAsset?: (prompt: Prompt) => void;
    container?: HTMLElement | null;
};

export function PromptDetailDialog({ prompt: selected, onClose, onCopy, onSaveAsset, container: parent }: PromptDetailDialogProps) {
    const [closing, setClosing] = useState<{ prompt: Prompt; container?: HTMLElement | null } | null>(null);
    const prompt = selected ?? closing?.prompt;
    const container = selected ? parent : closing?.container;
    const trigger = useRef<HTMLElement | null>(null);
    const scrollTop = useRef(0);
    const restoreScroll = useCallback((element: HTMLDivElement | null) => {
        if (element) element.scrollTop = scrollTop.current;
    }, []);
    const layer = { zIndex: container ? 1200 : 1000 };
    return (
        <Dialog.Root open={Boolean(selected)} onOpenChange={(open) => {
            if (open || !selected) return;
            setClosing({ prompt: selected, container: parent });
            onClose();
        }}>
            {prompt && <Dialog.Portal container={container}>
                <Dialog.Overlay className="fixed inset-0 bg-black/45 duration-300 motion-safe:data-open:animate-in motion-safe:data-open:fade-in-0 motion-safe:data-closed:animate-out motion-safe:data-closed:fade-out-0" style={layer} />
                <Dialog.Content aria-describedby={undefined} style={layer}
                    className="workbench-dialog prompt-detail fixed top-1/2 left-1/2 w-[calc(100%_-_16px)] max-w-[720px] -translate-x-1/2 -translate-y-1/2 rounded-[8px] bg-(--workbench-elevated-panel) px-6 py-5 text-(--workbench-elevated-text) outline-none duration-300 motion-safe:data-open:animate-in motion-safe:data-open:fade-in-0 motion-safe:data-open:zoom-in-95 motion-safe:data-closed:animate-out motion-safe:data-closed:fade-out-0 motion-safe:data-closed:zoom-out-95"
                    onOpenAutoFocus={() => {
                        trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
                    }}
                    onEscapeKeyDown={(event) => { if (document.querySelector(".workbench-image-preview")) event.preventDefault(); else event.stopPropagation(); }}
                    onCloseAutoFocus={(event) => {
                        event.preventDefault();
                        setClosing(null);
                        if (trigger.current?.isConnected && (document.activeElement === document.body || document.activeElement === container || event.currentTarget instanceof HTMLElement && event.currentTarget.contains(document.activeElement))) {
                            trigger.current.focus({ preventScroll: true });
                        }
                    }}>
                    <Dialog.Close aria-label="关闭" className="absolute right-3 top-3 grid size-8 cursor-pointer place-items-center rounded text-current/50 transition hover:bg-muted hover:text-current">
                        <X aria-hidden className="size-5" />
                    </Dialog.Close>
                    <Dialog.Title className="mb-2 pr-8 text-base font-semibold leading-6">{prompt.title}</Dialog.Title>
                    <div className="flex h-[calc(85vh_-_55px)] min-h-0 flex-col overflow-hidden">
                        <div ref={restoreScroll} onScroll={(event) => { scrollTop.current = event.currentTarget.scrollTop; }} role="region" aria-label="提示词内容" tabIndex={0}
                            className="min-h-0 min-w-0 flex-1 overflow-y-auto p-1">
                            <PromptImageGallery key={`${prompt.sourceId}:${prompt.id}`} prompt={prompt} />
                            <div className="flex flex-wrap gap-1.5">
                                {prompt.tags.map((tag) => <span key={tag} className="prompt-detail-tag">{tag}</span>)}
                            </div>
                            {prompt.description && <p className="mt-4 text-sm leading-6 text-stone-500 dark:text-stone-400">{prompt.description}</p>}
                            {prompt.preview && <pre className="mt-4 whitespace-pre-wrap wrap-anywhere rounded-lg bg-stone-100 p-3 text-xs leading-5 text-stone-600 dark:bg-stone-900 dark:text-stone-300">{prompt.preview}</pre>}
                            <p className="mt-4 whitespace-pre-wrap wrap-anywhere text-sm leading-7 text-stone-800 dark:text-stone-300">{prompt.prompt}</p>
                            {(prompt.createdAt || prompt.updatedAt) && <div className="mt-4 text-xs text-stone-500 dark:text-stone-400">
                                {prompt.createdAt && `创建：${formatPromptDate(prompt.createdAt)}`}
                                {prompt.createdAt && prompt.updatedAt && " · "}
                                {prompt.updatedAt && `更新：${formatPromptDate(prompt.updatedAt)}`}
                            </div>}
                        </div>
                        <div className="flex shrink-0 flex-wrap gap-2 pt-4">
                            <Button size="sm" type="button" onClick={() => onCopy(prompt.prompt)}><Copy className="size-4" />复制提示词</Button>
                            {onSaveAsset && <Button type="button" size="sm" variant="outline" onClick={() => onSaveAsset(prompt)}><FolderPlus className="size-4" />加入我的资产</Button>}
                        </div>
                    </div>
                </Dialog.Content>
            </Dialog.Portal>}
        </Dialog.Root>
    );
}
