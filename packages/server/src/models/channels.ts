import { accountChannelPrefix, defaultCallScriptId, type ModelCapability, type CallScript } from "@infinite-canvas/shared/models";
import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { StorageError } from "@infinite-canvas/shared/storage-data";
import type { FsStorage } from "../storage/fs-storage.js";

type SystemModel = { name: string; capability: ModelCapability; script?: string };
export type DesktopChannel = { userId: string; authorizationId: number; codexModels?: string[]; defaultCodexModel?: string; baseUrl?: string; apiKey?: string; models?: SystemModel[]; signal: AbortSignal };
export const desktopChannels = new WeakMap<FsStorage, DesktopChannel>();

export function publicChannels(channels: ModelChannel[]): ModelChannel[] {
    return channels.map((channel) => ({ ...channel, groups: channel.groups.map((group) => ({ ...group, apiKey: "", hasApiKey: Boolean(group.apiKey) })) }));
}

export async function saveChannels(storage: FsStorage, channels: ModelChannel[], clientId: string) {
    const previous = await storage.read<ModelChannel[]>("privateChannels", "channels");
    const value = channels.map((channel) => ({ ...channel, groups: channel.groups.map((group) => {
        const saved = previous?.value?.find((item) => item.id === channel.id)?.groups.find((item) => item.id === group.id);
        if (!group.apiKey && group.hasApiKey && !saved?.apiKey) throw new StorageError("STORAGE_INVALID");
        return { ...group, apiKey: group.apiKey || (group.hasApiKey ? saved!.apiKey : ""), hasApiKey: undefined };
    }) }));
    await storage.save("privateChannels", "channels", value, clientId);
    return { channels: publicChannels(value) };
}

export async function findChannelGroup(storage: FsStorage, groupId: string) {
    if (groupId.startsWith(accountChannelPrefix)) {
        const account = desktopChannels.get(storage);
        const id = `${accountChannelPrefix}${account?.userId}`;
        if (!account?.apiKey || !account.baseUrl || !account.models || groupId !== `${id}:models`) throw new Error("MODEL_CONFIG_MISSING");
        const scripts: CallScript[] = [];
        const models = account.models.map(({ name, capability, script }) => {
            const scriptId = script?.trim() ? `system-channel:${groupId}:${name}` : defaultCallScriptId(name, capability);
            if (script?.trim()) scripts.push({ id: scriptId, name: "系统调用脚本", description: "", capability, source: script });
            return { name, capability, scriptId };
        });
        const group: ModelChannel["groups"][number] = { id: groupId, name: "账号授权", apiKey: account.apiKey, models };
        return { channel: { id, name: "LLMRoam", baseUrl: account.baseUrl, groups: [group] }, group, scripts, signal: account.signal };
    }
    const record = await storage.read<ModelChannel[]>("privateChannels", "channels");
    for (const channel of record?.value ?? []) {
        const group = channel.groups.find((item) => item.id === groupId);
        if (group) return { channel, group };
    }
    throw new Error("MODEL_CONFIG_MISSING");
}
