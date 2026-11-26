import { channels } from "@workbench/services/channels/runtime";
import { useConfigStore, createModelChannel, createModelGroup, updateChannels } from "@workbench/stores/use-config-store";
import { guessCapability } from "@workbench/lib/model-utils";
import { cloudRequest } from "./api";
import { useUserStore } from "./session";

const prefix = "llmroam-account:";
let generation = 0;
let pending: Promise<void> | undefined;
export function setupAccountChannel() {
    if (pending) return pending;
    const user = useUserStore.getState().user;
    if (!user) return Promise.resolve();
    const epoch = generation;
    pending = (async () => {
        const credentials = await cloudRequest<{ apiKey: string; baseUrl: string }>("/auth/credentials", {});
        if (epoch !== generation || useUserStore.getState().user?.id !== user.id) return;
        const id = `${prefix}${user.id}`;
        const existing = useConfigStore.getState().config.channels.find((channel) => channel.id === id);
        const group = createModelGroup({ id: `${id}:models`, name: "账号授权", apiKey: credentials.apiKey, models: existing?.groups[0]?.models || [] });
        const channel = createModelChannel({ id, name: "LLMRoam", baseUrl: credentials.baseUrl, groups: [group] });
        // 先保存新凭据；模型列表失败时仍允许再次刷新，绝不回写过期密钥。
        await updateChannels([...useConfigStore.getState().config.channels.filter((item) => !item.id.startsWith(prefix)), channel]);
        const models = await channels.listModels(channel, group, "openai");
        if (epoch !== generation || useUserStore.getState().user?.id !== user.id) return;
        group.models = models.map((name) => group.models.find((model) => model.name === name) || { name, capability: guessCapability(name) });
        const current = useConfigStore.getState().config.channels;
        if (current.some((item) => item.id === id)) await updateChannels(current.map((item) => item.id === id ? { ...channel, groups: [group] } : item));
    })().finally(() => { pending = undefined; });
    return pending;
}
export async function clearAccountCredential() {
    generation++;
    await pending?.catch(() => undefined);
    const config = useConfigStore.getState().config;
    if (config.channels.some((item) => item.id.startsWith(prefix))) await updateChannels(config.channels.filter((item) => !item.id.startsWith(prefix)));
}
export async function revokeAccountCredentials() {
    await cloudRequest("/auth/revoke-credentials", {});
    await clearAccountCredential();
}
