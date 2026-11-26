import { channels } from "@workbench/services/channels/runtime";
import { useConfigStore, createModelChannel, createModelGroup, updateChannels } from "@workbench/stores/use-config-store";
import { guessCapability } from "@workbench/lib/model-utils";
import { cloudRequest } from "./api";
import { getSession, getSessionSignal } from "./session-context";

export const accountChannelPrefix = "llmroam-account:";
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
        const credentials = await cloudRequest<{ apiKey: string; baseUrl: string }>("/auth/credentials", {}, "POST", signal);
        if (!current()) return;
        const id = `${accountChannelPrefix}${session.userId}`;
        const existing = useConfigStore.getState().config.channels.find(channel => channel.id === id);
        const group = createModelGroup({ id: `${id}:models`, name: "账号授权", apiKey: credentials.apiKey, models: existing?.groups[0]?.models || [] });
        const channel = createModelChannel({ id, name: "LLMRoam", baseUrl: credentials.baseUrl, groups: [group] });
        await updateChannels([...useConfigStore.getState().config.channels.filter(item => !item.id.startsWith(accountChannelPrefix)), channel]);
        if (!current()) return;
        const models = await channels.listModels(channel, group, "openai", signal);
        if (!current()) return;
        group.models = models.map(name => group.models.find(model => model.name === name) || { name, capability: guessCapability(name) });
        const latest = useConfigStore.getState().config.channels;
        if (latest.some(item => item.id === id)) await updateChannels(latest.map(item => item.id === id ? { ...channel, groups: [group] } : item));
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
    await clearAccountCredential();
}

