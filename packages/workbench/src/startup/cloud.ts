import { getSession, subscribe } from "../features/llmroam/session-context";
import { privateChannelsRestricted, startSiteSettings, useSiteSettings } from "../services/site-settings";
import type { ChannelImport } from "../services/channels/import-link";
import type { CloudWebAdapter } from "../services/cloud/runtime";
export { takeChannelImportFromUrl } from "../services/channels/import-link";

export function startCloudSettings(account: Pick<CloudWebAdapter, "request">, lifetime: AbortSignal) {
    startSiteSettings(signal => account.request("/library/settings", undefined, "GET", signal), lifetime);
}

export function consumeChannelImport(channelImport: ChannelImport | undefined, lifetime: AbortSignal) {
    if (channelImport) {
        const consume = () => {
            if (lifetime.aborted || !channelImport || (!getSession().admin && !useSiteSettings.getState().settings)) return;
            const credentials = channelImport;
            channelImport = undefined;
            stopPolicy();
            stopRole();
            if (!privateChannelsRestricted()) void import("../stores/use-config-store").then(({ importChannelCredentials }) => importChannelCredentials(credentials, lifetime));
        };
        const stopPolicy = useSiteSettings.subscribe(consume);
        const stopRole = subscribe(consume);
        lifetime.addEventListener("abort", () => { stopPolicy(); stopRole(); channelImport = undefined; }, { once: true });
        consume();
    }
}
