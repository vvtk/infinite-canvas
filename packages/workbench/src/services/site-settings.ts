import { create } from "zustand";
import { getSession } from "@workbench/features/llmroam/session-context";
import type { PublicSettings } from "./cloud/admin";

type SiteState = { cloud: boolean; settings?: PublicSettings; cloudStorageEnabled?: boolean; error?: string };
let requestGeneration = 0;
export const useSiteSettings = create<SiteState>(() => ({ cloud: false }));

export function privateChannelsRestricted(state = useSiteSettings.getState(), admin = getSession().admin) {
    return state.cloud && !admin && state.settings?.hidePrivateChannels !== false;
}

export function pauseCloudStorageIfDisabled(body: unknown) {
    if (typeof body !== "object" || !body || !("code" in body) || body.code !== "CLOUD_STORAGE_DISABLED") return;
    // A settings read started before this rejection may still describe the old policy.
    requestGeneration++;
    useSiteSettings.setState({ cloudStorageEnabled: false });
}

export function startSiteSettings(request: (signal: AbortSignal) => Promise<PublicSettings>, lifetime: AbortSignal) {
    useSiteSettings.setState({ cloud: true, settings: undefined, cloudStorageEnabled: undefined, error: undefined });
    let pending: AbortController | undefined;
    const refresh = () => {
        pending?.abort();
        const controller = new AbortController();
        pending = controller;
        const signal = AbortSignal.any([controller.signal, lifetime, AbortSignal.timeout(10_000)]);
        const generation = ++requestGeneration;
        void request(signal).then((settings) => {
            if (signal.aborted || generation !== requestGeneration) return;
            useSiteSettings.setState({ settings, cloudStorageEnabled: settings.userCloudStorageEnabled, error: undefined });
        }).catch((error: unknown) => {
            if (!controller.signal.aborted && !lifetime.aborted && generation === requestGeneration && !useSiteSettings.getState().settings) {
                useSiteSettings.setState({ error: error instanceof Error ? error.message : "无法读取站点配置" });
            }
        });
    };
    for (const event of ["focus", "online", "canvas:site-settings-changed"]) {
        window.addEventListener(event, refresh, { signal: lifetime });
    }
    refresh();
}
