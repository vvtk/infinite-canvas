export function takeChannelImportFromUrl() {
    const params = new URLSearchParams(location.search);
    const names = ["baseUrl", "baseurl", "apiKey", "apikey"];
    if (!names.some((name) => params.has(name))) return;
    const baseUrl = (params.get("baseUrl") ?? params.get("baseurl"))?.replace(/\/+$/, "");
    const apiKey = params.get("apiKey") ?? params.get("apikey");
    names.forEach((name) => params.delete(name));
    history.replaceState(history.state, "", `${location.pathname}${params.size ? `?${params}` : ""}${location.hash}`);
    if (baseUrl) return { baseUrl, apiKey };
}

export type ChannelImport = NonNullable<ReturnType<typeof takeChannelImportFromUrl>>;
