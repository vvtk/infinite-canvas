import { formatConfigReference, parseComposerTokens } from "@infinite-canvas/shared/canvas/config-references";
import { attachmentDraftKey, upstreamAttachments, type AgentAttachment } from "./agent-attachments";
import type { ReadonlyCanvasNode } from "./types";

export type AgentTextReference = { id: string; title: string; text: string };
export type AgentPromptReference = {
    id: string;
    title: string;
    subtitle?: string;
    token: string;
    kind: "image" | "text" | "video" | "audio" | "file" | "group";
    image?: AgentAttachment;
};

type PromptSource = AgentPromptReference & { attachments: AgentAttachment[]; texts: AgentTextReference[] };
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

export function getAgentReferenceNodes(upstream: readonly ReadonlyCanvasNode[], nodes: readonly ReadonlyCanvasNode[], nodeId: string) {
    const materials = upstream.flatMap(node => node.type === "group"
        ? nodes.filter(child => child.metadata?.groupId === node.id) : [node]);
    return [...new Map(materials.filter(node => node.id !== nodeId).map(node => [node.id, node])).values()];
}

export function buildAgentPromptSources(upstream: readonly ReadonlyCanvasNode[], nodes: readonly ReadonlyCanvasNode[], nodeId: string, visibility?: AgentAttachmentVisibility) {
    const read = (node: ReadonlyCanvasNode) => {
        const attachments = upstreamAttachments([node]).filter(file => visibility?.get(attachmentDraftKey(file)) !== "removed");
        const content = node.type === "text" ? node.metadata?.content : undefined;
        const texts = typeof content === "string" && content.trim() ? [{ id: node.id, title: node.title, text: content }] : [];
        return { attachments, texts };
    };
    const sources = new Map<string, PromptSource>();
    const modelFiles = new Map<string, { source: PromptSource; nodeTitle: string }[]>();
    const candidates = new Map([...upstream, ...getAgentReferenceNodes(upstream, nodes, nodeId)].map(node => [node.id, node]));
    for (const node of candidates.values()) {
        if (node.id === nodeId) continue;
        const group = node.type === "group";
        const children = getAgentReferenceNodes([node], nodes, nodeId);
        const materials = children.map(read);
        const attachments = materials.flatMap(material => material.attachments);
        const texts = materials.flatMap(material => material.texts);
        if (!attachments.length && !texts.length) continue;
        const media = attachments[0]?.mimeType.split("/")[0];
        const kind = group ? "group" : texts.length ? "text" : media === "image" || media === "video" || media === "audio" ? media : "file";
        const modelFileName = kind === "file" && (node.type === "cadcraft:drawing" || node.type === "sketchup-viewer:model")
            ? attachments[0]?.name : undefined;
        const source: PromptSource = {
            id: node.id, title: modelFileName || node.title || attachments[0]?.name || node.id, token: formatConfigReference(node.id), kind,
            subtitle: group ? [...new Set([...attachments.map(file => file.name), ...texts.map(item => item.title)])].join("、") : modelFileName ? "" : undefined,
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
    return sources;
}

export function resolveAgentPrompt(prompt: string, sources: ReadonlyMap<string, PromptSource>, attachments: readonly AgentAttachment[], texts: readonly AgentTextReference[], titleFor: (id: string) => string | undefined) {
    const files = new Map(attachments.map(file => [file.id, file]));
    const textReferences = new Map(texts.map(text => [text.id, text]));
    let text = "";
    for (const token of parseComposerTokens(prompt)) {
        if (token.type === "text") {
            text += token.value;
            continue;
        }
        const source = sources.get(token.nodeId);
        if (!source) throw new Error(`引用「${titleFor(token.nodeId) || token.nodeId}」已断开或素材已移除，请调整引用后再发送。`);
        for (const file of source.attachments) files.set(file.id, file);
        for (const item of source.texts) textReferences.set(item.id, item);
        text += `@${source.title}`;
        if (source.subtitle) text += `（节点 ID：${source.id}）`;
        if (source.kind === "group") {
            const names = new Set([...source.attachments.map(file => file.name), ...source.texts.map(item => item.title)]);
            text += `（${[...names].join("、")}）`;
        }
    }
    return { text, attachments: [...files.values()], textReferences: [...textReferences.values()] };
}

export function formatAgentTextReferences(texts: readonly AgentTextReference[] = []) {
    return texts.length ? `\n参考文本：${JSON.stringify(texts.map(({ title, text }) => ({ title, text })))}` : "";
}
