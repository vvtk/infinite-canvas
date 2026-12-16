import { accountChannelPrefix, useConfigStore, createModelChannel, createModelGroup, updateChannels } from "@workbench/stores/use-config-store";
import { storage } from "@workbench/services/storage/runtime";
import type { ChannelModel } from "@infinite-canvas/shared/channels";
import { cloudRequest } from "./api";
import { useUserStore } from "./session";
import { getSession, getSessionSignal } from "./session-context";

export { accountChannelPrefix };
let generation = 0;
let credentialController = new AbortController();
let pending: { key: string; promise: Promise<void> } | undefined;
export function setupAccountChannel() {
    const session = getSession();
    if (!session.userId) return Promise.resolve();
    if (pending?.key === session.key) return pending.promise;
    const epoch = generation;
    const signal = AbortSignal.any([getSessionSignal(), credentialController.signal]);
    const current = () => epoch === generation && getSession().key === session.key;
    const promise = (async () => {
        const credentials = await cloudRequest<{ apiKey?: string; hasApiKey?: boolean; baseUrl: string }>("/auth/credentials", {}, "POST", signal);
        if (!current()) return;
        const id = `${accountChannelPrefix}${session.userId}`;
        // 系统渠道的开放模型和能力由后台目录提供，凭据仅用于执行请求。
        const personal = storage.cloudSync ? await storage.preferences.getItem<ChannelModel[]>(`agent:${id}`) : null;
        if (!current()) return;
        const channels = useConfigStore.getState().config.channels;
        const models = channels.find(channel => channel.id === id)?.groups.find(group => group.id === `${id}:models`)?.models ?? personal;
        const group = createModelGroup({ id: `${id}:models`, name: "账号授权", apiKey: credentials.apiKey, hasApiKey: credentials.hasApiKey, models: models ?? [] });
        const channel = createModelChannel({ id, name: "LLMRoam", baseUrl: credentials.baseUrl, groups: [group] });
        await updateChannels([...channels.filter(item => !item.id.startsWith(accountChannelPrefix)), channel]);
    })().finally(() => { if (pending?.promise === promise) pending = undefined; });
    pending = { key: session.key, promise };
    return promise;
}
export async function clearAccountCredential() {
    generation++;
    credentialController.abort();
    credentialController = new AbortController();
    pending = undefined;
    const config = useConfigStore.getState().config;
    if (config.channels.some(item => item.id.startsWith(accountChannelPrefix))) await updateChannels(config.channels.filter(item => !item.id.startsWith(accountChannelPrefix)));
}
export async function revokeAccountCredentials() {
    generation++;
    credentialController.abort();
    credentialController = new AbortController();
    await cloudRequest("/auth/revoke-credentials", {});
    if (window.canvasDesktop) useUserStore.getState().clearSession();
    await clearAccountCredential();
}
