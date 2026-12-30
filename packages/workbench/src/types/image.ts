export type ReferenceImage = {
    /** 仅用于创作输入框混合草稿；提交前分离到 documents，不作为模型图片。 */
    document?: import("@infinite-canvas/shared/agent-document").AgentDocument;
    id: string;
    name: string;
    type: string;
    dataUrl?: string;
    url?: string;
    storageKey?: string;
};
