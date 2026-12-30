import { documentMime, type AgentDocument } from "@infinite-canvas/shared/agent-document";
import { saveDocument } from "@workbench/services/agent/documents";
import { nanoid } from "nanoid";
import { useLayoutEffect, useMemo, useState } from "react";
import { imageBlobDimensions, saveImageBlob } from "@workbench/services/image-storage";
import { holdChatDraft, useAgentChatStore, type AgentChatImage } from "@workbench/stores/use-agent-chat-store";

type Draft = { controller: AbortController; images: AgentChatImage[]; documents: AgentDocument[]; adding: boolean };

export function useAgentImages(projectId: string, threadId?: string, draftThread = threadId) {
    const view = useMemo<{ draft?: Draft }>(() => ({}), [projectId, draftThread]);
    const [images, setImages] = useState<AgentChatImage[]>([]);
    const [documents, setDocuments] = useState<AgentDocument[]>([]);
    const [adding, setAdding] = useState(false);
    const [error, setError] = useState("");
    useLayoutEffect(() => {
        const draft: Draft = { controller: new AbortController(), images: [], documents: [], adding: false };
        view.draft = draft;
        setDocuments([]); setImages([]); setAdding(false); setError("");
        return () => {
            view.draft = undefined;
            draft.controller.abort();
        };
    }, [view]);

    function removeImage(key: string) {
        const draft = view.draft;
        if (!draft) return;
        draft.documents = draft.documents.filter(doc => doc.storageKey !== key);
        setDocuments(draft.documents);
        draft.images = draft.images.filter((image) => image.storageKey !== key);
        setImages((current) => current.filter((image) => image.storageKey !== key));
    }

    async function addImages(files: File[]) {
        const draft = view.draft, inputs = files;
        const history = useAgentChatStore.getState();
        if (!draft || !inputs.length || draft.adding || threadId && (history.receiving.has(threadId) || history.deletions.has(threadId))) return;
        const release = threadId && holdChatDraft(threadId), signal = draft.controller.signal;
        draft.adding = true;
        setAdding(true); setError("");
        try {
            for (const file of inputs) {
                if (documentMime(file.name)) {
                    const doc = await saveDocument(file);
                    signal.throwIfAborted();
                    draft.documents = [...draft.documents, doc];
                    setDocuments(draft.documents);
                    continue;
                }
                if (!file.type.startsWith("image/")) throw Error(`不支持附件「${file.name}」。`);
                const { width, height } = await imageBlobDimensions(file, signal);
                signal.throwIfAborted();
                const image = { mentionId: nanoid(), storageKey: await saveImageBlob(file), name: file.name, width, height, bytes: file.size, mimeType: file.type };
                signal.throwIfAborted();
                draft.images.push(image);
                setImages((current) => [...current, image]);
            }
        } catch (cause) {
            if (!signal.aborted) { console.error("[agent] add attachment", cause); setError(cause instanceof Error ? cause.message : "附件添加失败，请检查文件与存储空间后重试。"); }
        } finally {
            if (release) release();
            draft.adding = false;
            if (!signal.aborted) setAdding(false);
        }
    }

    function restoreImages(images: AgentChatImage[], docs: AgentDocument[] = []) {
        const draft = view.draft;
        if (!draft || draft.adding) return;
        draft.images = images.map(image => image.mentionId ? image : { ...image, mentionId: nanoid() });
        draft.documents = docs;
        setDocuments(docs);
        setImages(draft.images);
    }

    function capture() {
        const draft = view.draft;
        if (!draft) return;
        const sent = [...draft.images, ...draft.documents];
        return { signal: draft.controller.signal, received() {
            if (view.draft === draft) for (const image of sent) removeImage(image.storageKey);
        } };
    }

    return { images, documents, adding, error, addImages, removeImage, restoreImages, capture };
}
