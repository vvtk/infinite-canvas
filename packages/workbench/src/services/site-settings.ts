import { create } from "zustand";
import { getSession } from "@workbench/features/llmroam/session-context";
import type { PublicSettings } from "./cloud/admin";

type SiteState = { cloud: boolean; settings?: PublicSettings };
export const useSiteSettings = create<SiteState>(() => ({ cloud: false }));

export function privateChannelsRestricted(state = useSiteSettings.getState(), admin = getSession().admin) {
    return state.cloud && !admin && state.settings?.hidePrivateChannels !== false;
}

export function startSiteSettings(request: (signal: AbortSignal) => Promise<PublicSettings>, lifetime: AbortSignal) {
    useSiteSettings.setState({ cloud: true, settings: undefined });
    let pending: AbortController | undefined;
    const refresh = () => {
        pending?.abort();
        pending = new AbortController();
        const signal = AbortSignal.any([pending.signal, lifetime, AbortSignal.timeout(10_000)]);
        void request(signal).then((settings) => {
            if (!signal.aborted) useSiteSettings.setState({ settings });
        }).catch(() => { /* Retain the last successful policy during an outage. */ });
    };
    for (const event of ["focus", "online", "canvas:site-settings-changed"]) {
        window.addEventListener(event, refresh, { signal: lifetime });
    }
    refresh();
}
