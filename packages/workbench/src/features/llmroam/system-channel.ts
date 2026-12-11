import localforage from "localforage";
import { create } from "zustand";
import type { ModelCapability } from "@infinite-canvas/shared/models";
import { useConfigStore, encodeGroupModel, decodeGroupModel, defaultConfig, setAccountModels, selectableModelsByCapability, type AiConfig } from "@workbench/stores/use-config-store";
import { cloudRequest } from "./api";
import { accountChannelPrefix, setupAccountChannel } from "./credentials";
import { getSession, subscribe } from "./session-context";
import { generationOptionCategories, systemModelCapabilities, isDefaultLayerSplitModel, type GenerationOption, type GenerationOptionCategory, type SystemChannelSnapshot, type SystemGenerationOptions } from "../../../../../shared/system-channel";
import { normalizeGenerationOptions } from "@workbench/lib/generation-options";

export const systemSelectionKeys = ["imageModel", "videoModel", "textModel", "audioModel", "layerSplitModel"] as const;
export const systemPreferenceKeys = [
    "quality", "size", "background", "count", "canvasImageCount", "videoSize", "videoSeconds", "vquality",
    "videoGenerateAudio", "videoWatermark", "videoMode", "audioVoice", "audioFormat", "audioSpeed",
    "audioInstructions", "reasoningEffort", "systemPrompt", "nodeRegenerateBehavior",
] as const satisfies readonly (keyof AiConfig)[];
const preferenceKeys = [...systemSelectionKeys, ...systemPreferenceKeys];
export type SystemPreferenceKey = typeof preferenceKeys[number];
type Overrides = Partial<Record<SystemPreferenceKey, string>> & { generationOptions?: SystemGenerationOptions };
const capabilitySettings = {
    image: ["quality", "size", "background", "count", "canvasImageCount"],
    video: ["videoSize", "videoSeconds", "vquality", "videoGenerateAudio", "videoWatermark", "videoMode"],
    text: ["reasoningEffort"],
    audio: ["audioVoice", "audioFormat", "audioSpeed", "audioInstructions"],
} as const satisfies Record<ModelCapability, readonly SystemPreferenceKey[]>;
// Deliberately independent of the rotating business-data/session namespace.
const preferences = localforage.createInstance({ name: "infinite-canvas-v1:account-preferences", storeName: "system_overrides" });
export const useSystemChannelStore = create<{
    snapshot: SystemChannelSnapshot | null; loading: boolean; error: string;
    overrides: Overrides; preferencesReady: boolean;
}>(() => ({ snapshot: null, loading: false, error: "", overrides: {}, preferencesReady: false }));
let pending: { key: string; promise: Promise<void> } | undefined;
let loadingPreferences: { key: string; promise: Promise<void> } | undefined;
let saved = Promise.resolve();
let applying = false;
let sessionKey = getSession().key;
function sanitize(value: unknown): Overrides {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const overrides: Overrides = Object.fromEntries(preferenceKeys.flatMap(field => {
        const entry = (value as Record<string, unknown>)[field];
        return valid(field, entry) ? [[field, entry]] : [];
    }));
    const options = (value as Overrides).generationOptions;
    if (options && typeof options === "object") {
        const normalized = normalizeGenerationOptions(options);
        overrides.generationOptions = Object.fromEntries(generationOptionCategories.filter(category => Array.isArray(options[category])).map(category => [category, normalized[category]]));
    }
    return overrides;
}
function valid(field: SystemPreferenceKey, value: unknown): value is string {
    if (typeof value !== "string") return false;
    if (field === "reasoningEffort") return ["auto", "low", "medium", "high", "xhigh"].includes(value);
    if (field === "nodeRegenerateBehavior") return value === "new-node" || value === "overwrite" || value === "append";
    return true;
}
function preferenceError(error: unknown) {
    useSystemChannelStore.setState({ error: error instanceof Error ? error.message : "账号模型偏好保存失败" });
}
function persistOverrides() {
    const userId = getSession().userId;
    if (!userId) return Promise.resolve();
    const overrides = sanitize(useSystemChannelStore.getState().overrides);
    // Serialize saves and reads so fast account switches cannot read stale preferences.
    const write = saved.catch(() => undefined).then(async () => {
        await preferences.setItem(`v1:${userId}`, overrides);
    });
    saved = write;
    return write;
}
export function flushSystemPreferences() {
    // Retry the latest in-memory record on logout, but never overwrite an unloaded account.
    return useSystemChannelStore.getState().preferencesReady ? persistOverrides() : saved;
}
export function loadSystemPreferences() {
    const session = getSession();
    if (!session.userId || useSystemChannelStore.getState().preferencesReady) return Promise.resolve();
    if (loadingPreferences?.key === session.key) return loadingPreferences.promise;
    const promise = saved.catch(() => undefined).then(async () => {
        const stored = await preferences.getItem<unknown>(`v1:${session.userId}`);
        if (getSession().key === session.key) useSystemChannelStore.setState({ overrides: sanitize(stored), preferencesReady: true });
    }).finally(() => {
        if (loadingPreferences?.promise === promise) loadingPreferences = undefined;
    });
    loadingPreferences = { key: session.key, promise };
    return promise;
}
subscribe(() => {
    if (sessionKey === getSession().key) return;
    sessionKey = getSession().key;
    pending = undefined;
    loadingPreferences = undefined;
    setAccountModels(null);
    useSystemChannelStore.setState({ snapshot: null, loading: false, error: "", overrides: {}, preferencesReady: false });
});
function accountGroupId() {
    return `${accountChannelPrefix}${getSession().userId}:models`;
}
function isAccountSelection(value: string) {
    return decodeGroupModel(value)?.groupId === accountGroupId();
}
export function isSystemModel(model: string) {
    const group = decodeGroupModel(model)?.groupId;
    return Boolean(getSession().userId && group === accountGroupId());
}

export function useGenerationOptions(config: AiConfig, model: string) {
    const system = useSystemChannelStore(state => state.snapshot?.data.defaults.generationOptions);
    const personal = useSystemChannelStore(state => state.overrides.generationOptions);
    return normalizeGenerationOptions(isSystemModel(model) ? { ...system, ...personal } : config.generationOptions);
}

export function generationSystemPrompt(config: AiConfig, model: string, capability: ModelCapability) {
    const { snapshot, overrides } = useSystemChannelStore.getState();
    if (!snapshot || !isSystemModel(model)) return config.systemPrompt;
    const defaults = snapshot.data.defaults;
    const legacy = capability === "image" ? defaults.imageSystemPrompt : capability === "text" ? defaults.textSystemPrompt : capability === "video" ? defaults.videoSystemPrompt : "";
    return overrides.systemPrompt ?? defaults.systemPrompt ?? legacy;
}

export function generationDefaults(config: AiConfig, model: string, capability: ModelCapability): AiConfig {
    if (!isSystemModel(model)) return config;
    const { snapshot, overrides } = useSystemChannelStore.getState();
    const defaults = snapshot?.data.defaults;
    const next = { ...config };
    for (const field of capabilitySettings[capability]) {
        const value = overrides[field] ?? defaults?.[field] ?? defaultConfig[field];
        if (valid(field, value)) Object.assign(next, { [field]: value });
    }
    const behavior = overrides.nodeRegenerateBehavior ?? defaults?.nodeRegenerateBehavior;
    next.nodeRegenerateBehavior = behavior === "new-node" || behavior === "overwrite" || behavior === "append" ? behavior : defaultConfig.nodeRegenerateBehavior;
    return next;
}

export async function updateSystemGenerationOptions(category: GenerationOptionCategory, options?: GenerationOption[]) {
    const key = getSession().key;
    await loadSystemPreferences();
    if (!getSession().userId || getSession().key !== key) return;
    const { overrides } = useSystemChannelStore.getState();
    const generationOptions = { ...overrides.generationOptions };
    if (options) generationOptions[category] = options;
    else delete generationOptions[category];
    useSystemChannelStore.setState({ overrides: { ...overrides, generationOptions } });
    await persistOverrides();
}

/** Automatic application keeps available private selections and only replaces stale ones with a valid system model. */
export function applySystemPreferences(force = false) {
    const { snapshot, overrides, preferencesReady } = useSystemChannelStore.getState();
    if (!snapshot || !preferencesReady || !getSession().userId) return;
    const config = useConfigStore.getState().config;
    const group = config.channels.find(item => item.id === `${accountChannelPrefix}${getSession().userId}`)?.groups[0];
    if (!group) return;
    const patch: Partial<AiConfig> = {};
    for (const field of systemSelectionKeys) {
        const capability = systemModelCapabilities[field];
        const current = config[field];
        const managed = decodeGroupModel(current)?.groupId.startsWith(accountChannelPrefix);
        const name = overrides[field] ?? (snapshot.data.defaults[field] || (field === "layerSplitModel" ? snapshot.data.models.find(item => item.capability === "image" && snapshot.data.enabledModels.includes(item.name) && isDefaultLayerSplitModel(item.name))?.name : ""));
        const model = snapshot.data.models.find(item => item.name === name && item.capability === capability && snapshot.data.enabledModels.includes(item.name));
        // An unavailable override stays persisted, but cannot silently generate with a different model.
        const selection = model ? encodeGroupModel(group.id, model.name) : "";
        if (!force && current && !managed && (!selection || selectableModelsByCapability(config, capability).includes(current))) continue;
        patch[field] = selection;
    }
    if (!Object.entries(patch).some(([field, value]) => config[field as keyof AiConfig] !== value)) return;
    applying = true;
    try { useConfigStore.setState({ config: { ...config, ...patch } }); }
    finally { applying = false; }
}
/** Stores account model selections made in the workbench. */
export function observeSystemPreferences() {
    return useConfigStore.subscribe((state, previous) => {
        if (applying || !getSession().userId || !useSystemChannelStore.getState().preferencesReady) return;
        const config = state.config;
        const before = previous.config;
        if (config === before) return;
        const overrides = { ...useSystemChannelStore.getState().overrides };
        let changed = false;
        for (const field of systemSelectionKeys) {
            if (!config[field] && isAccountSelection(before[field]) && config.channels === before.channels) {
                overrides[field] = "";
                changed = true;
                continue;
            }
            if (!isAccountSelection(config[field])) continue;
            // Channel hydration/model refresh must not become a user override.
            if (config.channels === before.channels && config[field] !== before[field]) {
                overrides[field] = decodeGroupModel(config[field])!.model;
                changed = true;
            }
        }
        if (changed) {
            useSystemChannelStore.setState({ overrides });
            void persistOverrides().catch(preferenceError);
        }
        applySystemPreferences();
    });
}
export async function updateSystemPreference(field: SystemPreferenceKey, value: string | undefined) {
    const key = getSession().key;
    await loadSystemPreferences();
    if (!getSession().userId || getSession().key !== key) return;
    if (value !== undefined && !valid(field, value)) throw new Error("无效的系统渠道偏好");
    const overrides = { ...useSystemChannelStore.getState().overrides };
    if (value === undefined) delete overrides[field];
    else overrides[field] = value;
    useSystemChannelStore.setState({ overrides });
    const saved = persistOverrides();
    applySystemPreferences();
    await saved;
}
export async function resetSystemPreferences() {
    const key = getSession().key;
    await loadSystemPreferences();
    if (!getSession().userId || getSession().key !== key) return;
    useSystemChannelStore.setState({ overrides: {} });
    const saved = persistOverrides();
    applySystemPreferences();
    await saved;
}
export function refreshSystemChannel(force = false) {
    const session = getSession();
    if (!session.userId) return Promise.resolve();
    if (!force && pending?.key === session.key) return pending.promise;
    useSystemChannelStore.setState({ loading: true, error: "" });
    const promise = Promise.all([
        cloudRequest<SystemChannelSnapshot>("/system-channel"),
        loadSystemPreferences(),
    ]).then(([snapshot]) => {
        if (getSession().key !== session.key || pending?.promise !== promise) return;
        setAccountModels(accountGroupId(), snapshot.data.models.filter((model) => snapshot.data.enabledModels.includes(model.name)));
        useSystemChannelStore.setState({ snapshot });
        applySystemPreferences();
    }).catch(error => {
        if (getSession().key === session.key && pending?.promise === promise) preferenceError(error);
        throw error;
    }).finally(() => {
        if (pending?.promise === promise) {
            pending = undefined;
            if (getSession().key === session.key) useSystemChannelStore.setState({ loading: false });
        }
    });
    pending = { key: session.key, promise };
    return promise;
}
export async function initializeSystemChannel() {
    const key = getSession().key;
    await loadSystemPreferences();
    if (getSession().key !== key) return;
    await Promise.all([setupAccountChannel(), refreshSystemChannel()]);
    if (getSession().key === key) applySystemPreferences();
}
/** Explicit user action may switch private selections; automatic startup never does. */
export async function activateSystemChannel() {
    const { key, userId } = getSession();
    if (!userId) return;
    const { snapshot, preferencesReady } = useSystemChannelStore.getState();
    const hasAccountChannel = useConfigStore.getState().config.channels.some(channel => channel.id === `${accountChannelPrefix}${userId}` && channel.groups.length > 0);
    if (!snapshot || !preferencesReady || !hasAccountChannel) await initializeSystemChannel();
    if (getSession().key === key) applySystemPreferences(true);
}
