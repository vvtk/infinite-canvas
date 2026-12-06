import { accountChannelPrefix } from "@infinite-canvas/shared/models";
import type { ModelExecutionConfig } from "@infinite-canvas/shared/model-execution";
import { buildModelApiUrl } from "./script.js";

type SearchConfig = Pick<ModelExecutionConfig, "baseUrl" | "apiKey" | "groupId" | "model">;

export async function searchWeb(config: SearchConfig, query: string, signal?: AbortSignal, mapUrl = (url: string) => url): Promise<unknown> {
    signal?.throwIfAborted();
    const model = config.groupId?.startsWith(accountChannelPrefix) ? "gpt-6.2-sol" : config.model;
    const response = await fetch(mapUrl(buildModelApiUrl(config.baseUrl, "/alpha/search")), {
        method: "POST",
        headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model, commands: { search_query: [{ q: query }] } }),
        redirect: "error",
        signal,
    });
    if (!response.ok) throw new Error(`Web search HTTP ${response.status}`);
    const result: unknown = await response.json();
    signal?.throwIfAborted();
    if (!result || typeof result !== "object" || ("error" in result && result.error)) throw new Error("Invalid web search response");
    return result;
}
