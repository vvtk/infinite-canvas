import { documentMime, type AgentDocument } from "@infinite-canvas/shared/agent-document";
import { formatConfigReference, parseComposerTokens } from "@infinite-canvas/shared/canvas/config-references";
import { attachmentDraftKey, upstreamAttachments, type AgentAttachment } from "./agent-attachments";
import { getCanvasReferenceNodes as getAgentReferenceNodes } from "@infinite-canvas/shared/canvas/reference-nodes";
import type { ReadonlyCanvasConnection, ReadonlyCanvasNode } from "./types";

export { getAgentReferenceNodes };

export type AgentTextReference = { id: string; title: string; text: string };
export type AgentPromptReference = {
    id: string;
    title: string;
    subtitle?: string;
    keywords?: string;
    token: string;
    kind: "image" | "text" | "video" | "audio" | "file" | "group";
    image?: AgentAttachment;
};

type PromptSource = AgentPromptReference & { fileOnly?: boolean; documentId?: string; attachments: AgentAttachment[]; texts: AgentTextReference[] };
export type AgentAttachmentVisibility = ReadonlyMap<string, "sent" | "removed">;

export function markAgentAttachments(state: AgentAttachmentVisibility, attachments: readonly AgentAttachment[], mark: "sent" | "removed") {
    let next: Map<string, "sent" | "removed"> | undefined;
    for (const attachment of attachments) {
        const key = attachmentDraftKey(attachment);
        const previous = state.get(key);
        if (previous === "removed" || previous === mark) continue;
        (next ??= new Map(state)).set(key, mark);
    }
    return next ?? state;
}

export function retainAgentAttachmentVisibility(state: AgentAttachmentVisibility, defaults: readonly AgentAttachment[]) {
    const available = new Set(defaults.map(attachmentDraftKey));
    const next = new Map([...state].filter(([key]) => available.has(key)));
    return next.size === state.size ? state : next;
}

function materialKey(file: AgentAttachment) {
    return file.storageKey || file.modelStorageKey || file.url || file.id;
}

function mediaKind(file?: AgentAttachment) {
    const kind = file?.mimeType.split("/")[0];
    return kind === "image" || kind === "video" || kind === "audio" ? kind : "file";
}

export function agentTextReferences(node: ReadonlyCanvasNode): AgentTextReference[] {
    if (node.type !== "text") return [];
    const meta = node.metadata;
    const primary = meta?.texts?.find(item => item.id === (meta.primaryTextId ?? meta.texts?.[0]?.id));
    const text = primary?.content ?? meta?.content;
    return text?.trim() ? [{ id: node.id, title: node.title, text }] : [];
}

export function buildAgentPromptSources(upstream: readonly ReadonlyCanvasNode[], nodes: readonly ReadonlyCanvasNode[], nodeId: string, connections: readonly ReadonlyCanvasConnection[] = [], visibility?: AgentAttachmentVisibility, draftFiles: readonly AgentAttachment[] = [], history: readonly AgentDocument[] = []) {
    const read = (node: ReadonlyCanvasNode) => {
        const attachments = upstreamAttachments([node]).filter(file => visibility?.get(attachmentDraftKey(file)) !== "removed");
        return { attachments, texts: agentTextReferences(node) };
    };
    const sources = new Map<string, PromptSource>();
    const modelFiles = new Map<string, { source: PromptSource; nodeTitle: string }[]>();
    const candidates = new Map([...upstream, ...getAgentReferenceNodes(upstream, nodes, nodeId, connections)].map(node => [node.id, node]));
    for (const node of candidates.values()) {
        if (node.id === nodeId) continue;
        const group = node.type === "group";
        const children = getAgentReferenceNodes([node], nodes, nodeId, connections);
        const materials = children.map(read);
        const attachments = materials.flatMap(material => material.attachments);
        const texts = materials.flatMap(material => material.texts);
        if (!attachments.length && !texts.length) continue;
        const kind = group ? "group" : texts.length ? "text" : mediaKind(attachments[0]);
        const modelFileName = kind === "file" && (node.type === "cadcraft:drawing" || node.type === "sketchup-viewer:model")
            ? attachments[0]?.name : undefined;
        const doc = !group && attachments.length === 1 && documentMime(attachments[0].name) ? attachments[0] : undefined;
        const source: PromptSource = {
            documentId: doc?.id,
            id: node.id, title: modelFileName || node.title || attachments[0]?.name || node.id, token: formatConfigReference(node.id), kind,
            keywords: [node.title, ...attachments.map(file => file.name)].join(" "),
            subtitle: group ? [...new Set([...attachments.map(file => file.name), ...texts.map(item => item.title)])].join("、") : modelFileName ? "" : doc?.id,
            image: kind === "image" ? attachments[0] : undefined, attachments, texts,
        };
        sources.set(node.id, source);
        if (modelFileName) {
            const matches = modelFiles.get(modelFileName) ?? [];
            matches.push({ source, nodeTitle: node.title });
            modelFiles.set(modelFileName, matches);
        }
    }
    for (const matches of modelFiles.values()) {
        if (matches.length < 2) continue;
        const titleCounts = new Map<string, number>();
        for (const { nodeTitle } of matches) titleCounts.set(nodeTitle, (titleCounts.get(nodeTitle) ?? 0) + 1);
        for (const { source, nodeTitle } of matches) {
            source.subtitle = !nodeTitle ? source.id : titleCounts.get(nodeTitle) === 1 ? nodeTitle : `${nodeTitle} · ${source.id}`;
        }
    }
    // 单素材节点已经代表该附件；多附件节点仍允许分别指定原件和预览。
    const represented = new Set([...sources.values()].flatMap(source =>
        source.kind !== "group" && source.attachments.length === 1 ? [materialKey(source.attachments[0])] : []));
    for (const file of draftFiles) {
        const key = materialKey(file);
        if (represented.has(key) || visibility?.get(attachmentDraftKey(file)) === "removed") continue;
        represented.add(key);
        let id = `attachment:${file.mentionId ?? file.id}`;
        while (sources.has(id)) id = `attachment:${id}`;
        const kind = mediaKind(file);
        const documentId = documentMime(file.name) ? file.id : undefined;
        sources.set(id, {
            documentId, subtitle: documentId,
            id, token: formatConfigReference(id), title: file.name, kind, fileOnly: true,
            image: kind === "image" ? file : undefined, attachments: [file], texts: [],
        });
    }
    for (const doc of history) {
        if (represented.has(doc.storageKey)) continue;
        const id = `document:${doc.id}`;
        sources.set(id, { id, token: formatConfigReference(id), title: doc.name, subtitle: `历史附件 · ${doc.id}`,
            documentId: doc.id, kind: "file", attachments: [], texts: [] });
    }
    return sources;
}

export function resolveAgentPrompt(prompt: string, sources: ReadonlyMap<string, PromptSource>, attachments: readonly AgentAttachment[], texts: readonly AgentTextReference[], titleFor: (id: string) => string | undefined) {
    const files = new Map<string, AgentAttachment>();
    const add = (file: AgentAttachment) => {
        const key = materialKey(file);
        if (!files.has(key)) files.set(key, file);
    };
    attachments.forEach(add);
    const textReferences = new Map(texts.map(text => [text.id, text]));
    let text = "";
    for (const token of parseComposerTokens(prompt)) {
        if (token.type === "text") {
            text += token.value;
            continue;
        }
        const source = sources.get(token.nodeId);
        if (!source && token.nodeId.startsWith("attachment:")) throw new Error("引用的附件已移除，请调整引用后再发送。");
        if (!source) throw new Error(`引用「${titleFor(token.nodeId) || token.nodeId}」已断开或素材已移除，请调整引用后再发送。`);
        source.attachments.forEach(add);
        for (const item of source.texts) textReferences.set(item.id, item);
        text += `@${source.title}`;
        if (source.documentId) {
            text += `（附件 ID：${source.documentId}）`;
        } else if (source.fileOnly) {
            const index = [...files.keys()].indexOf(materialKey(source.attachments[0]));
            text += `（本轮附件${index + 1}）`;
        } else if (source.subtitle || [...sources.values()].some(other => other !== source && other.title === source.title)) {
            text += `（节点 ID：${source.id}）`;
        }
        if (source.kind === "group") {
            const names = new Set([...source.attachments.map(file => file.name), ...source.texts.map(item => item.title)]);
            text += `（${[...names].join("、")}）`;
        }
    }
    return { text, ...(text !== prompt && { mentionDraft: prompt }), attachments: [...files.values()], textReferences: [...textReferences.values()] };
}

export function formatAgentTextReferences(texts: readonly AgentTextReference[] = []) {
    return texts.length ? `\n参考文本：${JSON.stringify(texts)}` : "";
}
