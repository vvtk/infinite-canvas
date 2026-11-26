import { create } from "zustand";
import type { ModelCapability } from "@infinite-canvas/shared/models";
import { useConfigStore, encodeGroupModel, type AiConfig } from "@workbench/stores/use-config-store";
import { cloudRequest } from "./api";
import { accountChannelPrefix, setupAccountChannel } from "./credentials";
import { getSession, subscribe } from "./session-context";

export type SystemChannelSnapshot = {
    revision: number;
    data: {
        models: { name: string; capability: ModelCapability; script?: string }[];
        enabledModels: string[];
        defaults: Record<string, string | boolean>;
    };
};
export const useSystemChannelStore = create<{ snapshot: SystemChannelSnapshot | null; loading: boolean; error: string }>(() => ({ snapshot: null, loading: false, error: "" }));
let pending: { key: string; promise: Promise<void> } | undefined;
let sessionKey = getSession().key;
subscribe(() => {
    if (sessionKey !== getSession().key) {
        sessionKey = getSession().key;
        pending = undefined;
        useSystemChannelStore.setState({ snapshot: null, loading: false, error: "" });
    }
});
export function refreshSystemChannel() {
    const session = getSession();
    if (!session.userId) return Promise.resolve();
    if (pending?.key === session.key) return pending.promise;
    useSystemChannelStore.setState({ loading: true, error: "" });
    const promise = cloudRequest<SystemChannelSnapshot>("/system-channel").then(snapshot => {
        if (getSession().key === session.key) useSystemChannelStore.setState({ snapshot });
    }).catch(error => {
        if (getSession().key === session.key) useSystemChannelStore.setState({ error: error instanceof Error ? error.message : "系统渠道加载失败" });
        throw error;
    }).finally(() => {
        if (pending?.promise === promise) pending = undefined;
        if (getSession().key === session.key) useSystemChannelStore.setState({ loading: false });
    });
    pending = { key: session.key, promise };
    return promise;
}
/** Only fields supported by the current workbench are applied. */
export const systemPreferenceKeys = [
    "quality", "size", "background", "count", "canvasImageCount", "videoSeconds", "vquality",
    "videoGenerateAudio", "videoWatermark", "videoMode", "audioVoice", "audioFormat", "audioSpeed",
    "audioInstructions", "reasoningEffort",
] as const satisfies readonly (keyof AiConfig)[];
export async function activateSystemChannel() {
    const key = getSession().key;
    await Promise.all([setupAccountChannel(), refreshSystemChannel()]);
    if (getSession().key !== key) return;
    const snapshot = useSystemChannelStore.getState().snapshot;
    const channel = useConfigStore.getState().config.channels.find(item => item.id === `${accountChannelPrefix}${getSession().userId}`);
    if (!snapshot || !channel) return;
    const group = channel.groups[0];
    if (!group) return;
    const patch: Partial<AiConfig> = {};
    for (const capability of ["image", "video", "text", "audio"] as const) {
        const field = `${capability}Model` as const;
        const name = snapshot.data.defaults[field];
        const model = snapshot.data.models.find(item => item.name === name && item.capability === capability && snapshot.data.enabledModels.includes(item.name));
        if (model && group.models.some(item => item.name === model.name)) patch[field] = encodeGroupModel(group.id, model.name);
    }
    for (const field of systemPreferenceKeys) {
        const value = snapshot.data.defaults[field];
        if (typeof value === "string" && (field !== "reasoningEffort" || ["auto", "low", "medium", "high", "xhigh"].includes(value))) Object.assign(patch, { [field]: value });
    }
    useConfigStore.setState(state => ({ config: { ...state.config, ...patch } }));
}

