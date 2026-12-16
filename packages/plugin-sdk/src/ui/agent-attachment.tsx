import { File as FileIcon, FileText, Image as ImageIcon, Music2, Video, X } from "lucide-react";
import { useEffect, useState } from "react";
import { attachmentDraftKey, readAttachmentImage, type AgentAttachment } from "../agent-attachments";
import type { AgentTextReference } from "../agent-prompt-references";
import type { PluginContext } from "../types";

type AttachmentImageAccess = { images: Pick<PluginContext["images"], "preview" | "read">; readAttachmentFile: PluginContext["files"]["read"]; signal: AbortSignal };

export function TextReferenceCard({ reference }: { reference: AgentTextReference }) {
    return <span title={reference.text} className="flex max-w-40 shrink-0 self-center items-center gap-1 rounded-md border border-border px-1.5 py-1 text-xs">
        <FileText className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{reference.title}</span>
    </span>;
}

function AttachmentThumbnail({ attachment, images, readAttachmentFile, signal }: AttachmentImageAccess & { attachment: AgentAttachment }) {
    const { source, storageKey, modelStorageKey, url: sourceUrl } = attachment;
    const [src, setSrc] = useState<string>();
    useEffect(() => {
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        let url: string | undefined;
        setSrc(undefined);
        void (async () => {
            const blob = await readAttachmentImage({ source, storageKey, modelStorageKey, url: sourceUrl }, images, readAttachmentFile, active);
            active.throwIfAborted();
            if (!blob) return;
            url = URL.createObjectURL(blob);
            setSrc(url);
        })().catch(() => {});
        return () => {
            controller.abort();
            if (url) URL.revokeObjectURL(url);
        };
    }, [images, modelStorageKey, readAttachmentFile, signal, source, sourceUrl, storageKey]);
    return src
        ? <img src={src} alt="" className="size-full object-contain" onError={() => setSrc(undefined)} />
        : <ImageIcon className="size-[18px]" aria-hidden />;
}

export function AttachmentCard({ attachment, images, readAttachmentFile, signal, onRemove, disabled }: AttachmentImageAccess & { attachment: AgentAttachment; onRemove?: () => void; disabled?: boolean }) {
    const source = attachment.source === "upload" ? "聊天上传" : attachment.source === "current" ? "当前模型" : "上游节点";
    const kind = attachment.mimeType.split("/")[0];
    const Icon = kind === "video" ? Video : kind === "audio" ? Music2 : FileIcon;
    const fileType = attachment.name.match(/\.([^.]+)$/)?.[1]?.toUpperCase() ?? "文件";
    const type = kind === "image" ? "图片" : kind === "video" ? "视频" : kind === "audio" ? "音频" : fileType;
    const label = `${source}${type}附件：${attachment.name}`;
    return <div className="relative size-12 shrink-0" title={label}>
        <span className="flex size-full items-center justify-center overflow-hidden rounded-lg border border-border text-muted-foreground transition-colors hover:bg-accent" role="img" aria-label={label}>
            {kind === "image"
                ? <AttachmentThumbnail key={attachmentDraftKey(attachment)} attachment={attachment} images={images} readAttachmentFile={readAttachmentFile} signal={signal} />
                : <Icon className="size-[18px]" aria-hidden />}
        </span>
        {onRemove && <button
            type="button"
            disabled={disabled}
            className="flex size-4 items-center justify-center rounded-full border border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
            style={{ position: "absolute", top: 2, right: 2, zIndex: 1 }}
            aria-label={`移除附件：${attachment.name}`}
            onPointerDown={event => event.stopPropagation()}
            onMouseDown={event => event.stopPropagation()}
            onClick={event => {
                event.preventDefault();
                event.stopPropagation();
                onRemove();
            }}
        ><X className="size-3" aria-hidden /></button>}
    </div>;
}
