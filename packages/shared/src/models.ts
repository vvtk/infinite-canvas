export const modelCapabilities = ["image", "video", "text", "audio"] as const;
export type ModelCapability = typeof modelCapabilities[number];

export const groupModelSeparator = "::";
export const accountChannelPrefix = "llmroam-account:";

export function decodeGroupModel(value: string) {
    const index = value.indexOf(groupModelSeparator);
    if (index < 0) return null;
    return { groupId: value.slice(0, index), model: value.slice(index + groupModelSeparator.length) };
}

export function modelOptionName(value: string) {
    return decodeGroupModel(value)?.model || value;
}

export type ModelOption = {
    /**
     * 调用时使用的模型标识。
     */
    value: string;
    /**
     * 模型的显示名称。
     */
    label: string;
};

export type CallScript = {
    /**
     * 脚本库中的唯一标识，模型通过它选择调用方式。
     */
    id: string;
    /**
     * 在选择面板展示的名称。
     */
    name: string;
    /**
     * 帮助用户选择的简短说明。
     */
    description: string;
    /**
     * 可选的 Logo 地址或 data URL。
     */
    logo?: string;
    /**
     * 单色 Logo 在深色主题下反色。
     */
    invertInDark?: boolean;
    /**
     * 脚本唯一适用的用途。
     */
    capability: ModelCapability;
    /**
     * 当前用途的完整可编辑源码。
     */
    source: string;
};

/**
 * 新增模型或切换用途时，按名称和用途预选调用脚本。
 */
export function defaultCallScriptId(name: string, capability: ModelCapability) {
    if (capability === "image" && /gemini|nano[-_ ]?banana/i.test(name)) return "gemini-image";
    if (capability === "image" && /grok.*image/i.test(name)) return "grok-image";
    if (capability === "video" && /grok.*video/i.test(name)) return "grok-video-generations";
    if (capability === "video" && name.toLowerCase() === "muse-video") return "openai-multimodal-video";
    if (capability === "audio") return "openai-chat-audio";
    return `openai-${capability}`;
}
