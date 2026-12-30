import { File as FileIcon, FileText, FileSpreadsheet, Presentation, Image as ImageIcon, Music2, Video } from "lucide-react";
import { useEffect, useState } from "react";
import { documentMime, type AgentDocument, attachmentDraftKey, readAttachmentImage, type AgentAttachment } from "../agent-attachments";
import type { AgentTextReference } from "../agent-prompt-references";
import type { PluginContext } from "../types";
import { ReferenceCard } from "./reference-card";
import { Dialog, DialogContent, DialogTitle } from "./dialog";

type AttachmentImageAccess = { images: Pick<PluginContext["images"], "preview" | "read">; media: Pick<PluginContext["media"], "read" | "previewDocument">; readAttachmentFile: PluginContext["files"]["read"]; signal: AbortSignal };

export function TextReferenceCard({ reference, onRemove, disabled }: { reference: AgentTextReference; onRemove?: () => void; disabled?: boolean }) {
    return <ReferenceCard title={reference.title} onRemove={onRemove} disabled={disabled} preview={() => <div className="max-h-52 w-72 overflow-auto whitespace-pre-wrap text-sm">{reference.text}</div>}>
        <FileText className="size-4 opacity-65" aria-hidden />
    </ReferenceCard>;
}

function AttachmentMedia({ attachment, images, media, readAttachmentFile, signal, original = false, thumbnail = false }: AttachmentImageAccess & { attachment: AgentAttachment; original?: boolean; thumbnail?: boolean }) {
    const { source, storageKey, modelStorageKey, url: sourceUrl } = attachment;
    const [src, setSrc] = useState<string>();
    const [failed, setFailed] = useState(false);
    const kind = attachment.mimeType.split("/")[0];
    useEffect(() => {
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        let url: string | undefined;
        setSrc(undefined);
        setFailed(false);
        void (async () => {
            const blob = kind === "image" && !original
                ? await readAttachmentImage({ source, storageKey, modelStorageKey, url: sourceUrl }, images, readAttachmentFile, active)
                : source === "upload" && storageKey ? await readAttachmentFile(storageKey)
                : await (kind === "image" ? images : media).read(storageKey, sourceUrl, active);
            active.throwIfAborted();
            if (!blob) { setFailed(true); return; }
            url = URL.createObjectURL(blob);
            setSrc(url);
        })().catch(() => { if (!active.aborted) setFailed(true); });
        return () => {
            controller.abort();
            if (url) URL.revokeObjectURL(url);
        };
    }, [images, media, modelStorageKey, readAttachmentFile, signal, source, sourceUrl, storageKey, kind, original]);
    if (!src) return <div className={thumbnail ? "grid size-full place-items-center" : "grid h-32 place-items-center text-sm text-muted-foreground"}>
        {failed && !thumbnail ? "无法读取素材" : <ImageIcon className="size-[18px]" aria-hidden />}
    </div>;
    if (kind === "video") return <video src={src} controls className="max-h-52 w-72 rounded-lg" />;
    if (kind === "audio") return <audio src={src} controls className="w-72" />;
    return <img src={src} alt={thumbnail ? "" : attachment.name} className={thumbnail ? "size-full object-contain" : original ? "max-h-[75dvh] w-full object-contain" : "max-h-52 w-full rounded-lg object-contain"} onError={() => { setSrc(undefined); setFailed(true); }} />;
}

export function DocumentCard({ file, preview, onRemove, disabled }: {
    file: AgentDocument; preview(file: AgentDocument): void; onRemove?(): void; disabled?: boolean;
}) {
    const ext = file.name.split(".").pop()!.toUpperCase();
    const Icon = /^(XLSX?|CSV)$/.test(ext) ? FileSpreadsheet : ext.startsWith("PPT") ? Presentation : FileText;
    const detail = file.bytes === undefined ? ext : `${ext} · ${file.bytes >= 1048576 ? `${(file.bytes / 1048576).toFixed(1)} MiB` : `${Math.ceil(file.bytes / 1024)} KiB`}`;
    return <ReferenceCard title={file.name} style={{ width: 164 }} disabled={disabled} onRemove={onRemove}
        preview={() => <div className="max-w-64 break-all text-xs">{file.name}<div className="mt-1 opacity-70">{detail}</div></div>}>
        <button type="button" aria-label={`预览 ${file.name}`} onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); preview(file); }}
            className="flex size-full min-w-0 items-center gap-2 rounded-xl px-2 text-left hover:bg-black/5 dark:hover:bg-white/10">
            <Icon className="size-5 shrink-0 opacity-75" /><span className="min-w-0"><span className="block truncate text-xs">{file.name}</span>
                <span className="block text-[10px] opacity-65">{detail}</span></span>
        </button>
    </ReferenceCard>;
}

export function AttachmentCard({ attachment, onRemove, disabled, ...access }: AttachmentImageAccess & { attachment: AgentAttachment; onRemove?: () => void; disabled?: boolean }) {
    const [original, setOriginal] = useState(false);
    if (attachment.storageKey && documentMime(attachment.name) && access.media.previewDocument) {
        return <DocumentCard file={{ ...attachment, storageKey: attachment.storageKey }} preview={access.media.previewDocument} onRemove={onRemove} disabled={disabled} />;
    }
    const source = attachment.source === "upload" ? "聊天上传" : attachment.source === "current" ? "当前模型" : "上游节点";
    const kind = attachment.mimeType.split("/")[0];
    const Icon = kind === "video" ? Video : kind === "audio" ? Music2 : FileIcon;
    const fileType = attachment.name.match(/\.([^.]+)$/)?.[1]?.toUpperCase() ?? "文件";
    const type = kind === "image" ? "图片" : kind === "video" ? "视频" : kind === "audio" ? "音频" : fileType;
    const label = `${source}${type}附件：${attachment.name}`;
    return <>
        <ReferenceCard title={attachment.name} disabled={disabled} onRemove={onRemove} preview={signal => <div className="w-72 space-y-2">
            {["image", "video", "audio"].includes(kind)
                ? <AttachmentMedia attachment={attachment} {...access} signal={AbortSignal.any([access.signal, signal])} />
                : <div className="max-h-52 overflow-auto whitespace-pre-wrap text-sm">{label}</div>}
            {kind === "image" && <button type="button" className="rounded-md px-2 py-1 text-xs hover:bg-black/5 dark:hover:bg-white/10" onClick={() => setOriginal(true)}>查看原图</button>}
        </div>}>
            {kind === "image" ? <AttachmentMedia key={attachmentDraftKey(attachment)} attachment={attachment} {...access} thumbnail /> : <Icon className="size-4 opacity-65" aria-hidden />}
        </ReferenceCard>
        <Dialog open={original} onOpenChange={setOriginal}>
            <DialogContent className="w-[90vw] sm:max-w-[90vw]" aria-describedby={undefined} data-canvas-shortcuts-ignore data-canvas-no-zoom
                onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
                <DialogTitle>{attachment.name}</DialogTitle>
                <AttachmentMedia attachment={attachment} {...access} original />
            </DialogContent>
        </Dialog>
    </>;
}
