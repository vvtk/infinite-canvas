import { z } from "zod";

const formats: Record<string, string> = {
    pdf: "application/pdf", doc: "application/msword", xls: "application/vnd.ms-excel", ppt: "application/vnd.ms-powerpoint",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", csv: "text/csv",
};
export const documentAccept = Object.keys(formats).map(ext => `.${ext}`).join(",");
export const documentMaxBytes = 50 * 1024 * 1024;
export function documentMime(name: string): string | undefined {
    const ext = name.match(/\.([a-z]+)$/i)?.[1].toLowerCase();
    return ext && Object.hasOwn(formats, ext) ? formats[ext] : undefined;
}
export function validateDocument(name: string, bytes: number) {
    const mimeType = documentMime(name);
    if (!mimeType || /[\\/\x00-\x1f]/.test(name)) throw Error(`不支持文档「${name}」`);
    if (bytes > documentMaxBytes) throw Error(`「${name}」超过单份文档 50 MiB 限制。`);
    return mimeType;
}
export const agentDocumentSchema = z.object({
    id: z.string().min(1), name: z.string().refine(name => !!documentMime(name) && !/[\\/\x00-\x1f]/.test(name)),
    storageKey: z.string().min(1), mimeType: z.string(), bytes: z.number().int().nonnegative().max(documentMaxBytes).optional(),
});
export type AgentDocument = z.infer<typeof agentDocumentSchema>;
export type DocumentMessage = { documents?: AgentDocument[]; round?: { supplements?: { documents?: AgentDocument[]; unconfirmed?: boolean }[] } };
export function messageDocuments(item: DocumentMessage) {
    return [...item.documents ?? [], ...(item.round?.supplements ?? []).flatMap(s => s.unconfirmed ? [] : s.documents ?? [])];
}
