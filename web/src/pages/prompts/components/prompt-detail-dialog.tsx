import { Copy, FolderPlus, ZoomIn } from "lucide-react";
import { Button, Image, Modal, Space, Tag } from "antd";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import { formatPromptDate, type Prompt } from "@/services/api/prompts";

function PromptImageGallery({ prompt }: { prompt: Prompt }) {
    const { t } = useTranslation();
    const [selected, setSelected] = useState(0);
    const [previewOpen, setPreviewOpen] = useState(false);
    const thumbnails = useRef<HTMLDivElement>(null);
    const urls = [...new Set([prompt.coverUrl, ...prompt.referenceImageUrls].filter(Boolean))];
    const current = Math.min(selected, Math.max(0, urls.length - 1));

    useEffect(() => {
        const strip = thumbnails.current;
        const thumbnail = strip?.children.item(current);
        if (!strip || !thumbnail) return;
        const stripBounds = strip.getBoundingClientRect();
        const imageBounds = thumbnail.getBoundingClientRect();
        if (imageBounds.left < stripBounds.left + 4) {
            strip.scrollLeft += imageBounds.left - stripBounds.left - 4;
        } else if (imageBounds.right > stripBounds.right - 4) {
            strip.scrollLeft += imageBounds.right - stripBounds.right + 4;
        }
    }, [current]);

    if (!urls.length) return null;

    const imageAlt = t("prompts.galleryImage", { title: prompt.title, number: current + 1 });
    const previewLabel = t("prompts.galleryZoom");
    return (
        <div role="group" aria-label={t("prompts.gallery")} className="mb-4 min-w-0 space-y-2">
            <button
                type="button"
                aria-label={previewLabel}
                aria-haspopup="dialog"
                title={previewLabel}
                className="group relative block h-[min(38dvh,23rem)] w-full cursor-zoom-in overflow-hidden rounded-lg bg-muted focus-visible:outline-2 focus-visible:outline-offset-2"
                onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true });
                    setPreviewOpen(true);
                }}
            >
                <img src={urls[current]} alt={imageAlt} className="h-full w-full object-contain" draggable={false} />
                <span aria-hidden="true" className="pointer-events-none absolute right-2 bottom-2 grid size-8 place-items-center rounded-md bg-black/65 text-white group-hover:bg-black/85">
                    <ZoomIn className="size-4" />
                </span>
            </button>
            {urls.length > 1 ? (
                <div ref={thumbnails} role="group" aria-label={t("prompts.galleryThumbnails")} className="thin-scrollbar flex gap-2 overflow-x-auto p-1">
                    {urls.map((src, index) => (
                        <button
                            key={src}
                            type="button"
                            aria-label={t("prompts.gallerySelect", { number: index + 1, total: urls.length })}
                            aria-pressed={index === current}
                            className={cn(
                                "size-14 shrink-0 cursor-pointer overflow-hidden rounded-md border-2 bg-muted p-0.5 focus-visible:outline-2 focus-visible:outline-offset-1 sm:size-16",
                                index === current ? "border-primary" : "border-transparent hover:border-muted-foreground/50",
                            )}
                            onClick={() => setSelected(index)}
                        >
                            <img src={src} alt="" className="h-full w-full rounded-sm object-contain" loading="lazy" draggable={false} />
                        </button>
                    ))}
                </div>
            ) : null}
            <Image.PreviewGroup items={urls} preview={{ open: previewOpen, current, alt: imageAlt, onOpenChange: setPreviewOpen, onChange: setSelected }} />
        </div>
    );
}

export function PromptDetailDialog({ prompt, onClose, onCopy, onSaveAsset }: { prompt: Prompt | null; onClose: () => void; onCopy: (prompt: string) => void; onSaveAsset?: (prompt: Prompt) => void }) {
    const { i18n, t } = useTranslation();

    return (
        <Modal title={prompt?.title} open={Boolean(prompt)} onCancel={onClose} footer={null} width={720} centered styles={{ body: { maxHeight: "calc(88dvh - 68px)", display: "flex", flexDirection: "column" } }}>
            {prompt ? (
                <div className="flex min-h-0 min-w-0 flex-col">
                    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-1">
                        <PromptImageGallery key={`${prompt.sourceId}:${prompt.id}`} prompt={prompt} />
                        <div className="flex flex-wrap gap-1.5">
                            {prompt.tags.map((tag) => (
                                <Tag key={tag} className="m-0">
                                    {tag}
                                </Tag>
                            ))}
                        </div>
                        {prompt.description ? <p className="mt-4 text-sm leading-6 text-stone-500 dark:text-stone-400">{prompt.description}</p> : null}
                        {prompt.preview ? <pre className="mt-4 whitespace-pre-wrap wrap-anywhere rounded-lg bg-stone-100 p-3 text-xs leading-5 text-stone-600 dark:bg-stone-900 dark:text-stone-300">{prompt.preview}</pre> : null}
                        <p className="mt-4 whitespace-pre-wrap wrap-anywhere text-sm leading-7 text-stone-800 dark:text-stone-300">{prompt.prompt}</p>
                        {prompt.createdAt || prompt.updatedAt ? <div className="mt-4 text-xs text-stone-500 dark:text-stone-400">{prompt.createdAt ? t("common.created", { date: formatPromptDate(prompt.createdAt, i18n.resolvedLanguage) }) : null}{prompt.createdAt && prompt.updatedAt ? " · " : null}{prompt.updatedAt ? t("common.updated", { date: formatPromptDate(prompt.updatedAt, i18n.resolvedLanguage) }) : null}</div> : null}
                    </div>
                    <div className="mt-3 shrink-0 border-t border-border pt-3">
                        <Space wrap>
                            <Button type="primary" icon={<Copy className="size-4" />} onClick={() => onCopy(prompt.prompt)}>
                                {t("common.copyPrompt")}
                            </Button>
                            {onSaveAsset ? (
                                <Button icon={<FolderPlus className="size-4" />} onClick={() => onSaveAsset(prompt)}>
                                    {t("common.addToAssets")}
                                </Button>
                            ) : null}
                        </Space>
                    </div>
                </div>
            ) : null}
        </Modal>
    );
}
