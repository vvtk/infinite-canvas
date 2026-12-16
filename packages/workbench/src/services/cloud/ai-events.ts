import { cleanLogText, logParameterKeys, readUsage, type Usage } from "@infinite-canvas/shared/ai-log";
import type { ModelCallFinished, ModelCallStarted } from "@infinite-canvas/shared/model-calls";
import { accountChannelPrefix } from "@infinite-canvas/shared/models";
import { cloudRequest, getCloudWeb } from "./runtime";

type MediaType = "image" | "video" | "audio";
const unknownUsage: Usage = { inputTokens: null, outputTokens: null, totalTokens: null };

function finiteTokens(value: number | undefined) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function callUsage(call?: ModelCallFinished): Usage {
    if (call?.usage) {
        const inputTokens = finiteTokens(call.usage.inputTokens);
        const outputTokens = finiteTokens(call.usage.outputTokens);
        return { inputTokens, outputTokens, totalTokens: finiteTokens(call.usage.totalTokens) ?? (inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null) };
    }
    const requests = call?.upstream?.filter(entry => (entry.method === "POST" || call.kind === "video-query") && entry.status !== undefined && entry.status >= 200 && entry.status < 300);
    if (!requests?.length) return unknownUsage;
    const usage = requests.map(entry => readUsage(entry.response));
    const sum = (key: keyof Usage) => usage.every(entry => entry?.[key] != null) ? usage.reduce((total, entry) => total + (entry?.[key] ?? 0), 0) : null;
    return { inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), totalTokens: sum("totalTokens") };
}

export function startCloudCallReport(started: ModelCallStarted, secrets: string[], reasoningEffort: string) {
    const adapter = getCloudWeb();
    const session = adapter?.getSession();
    if (!session?.userId) return;
    if (adapter?.mode === "desktop" && started.groupId !== `${accountChannelPrefix}${session.userId}:models`) return;

    const { request, kind } = started;
    const inputCounts: Record<MediaType, number> = { image: request?.images ?? 0, video: request?.videos ?? 0, audio: request?.audios ?? 0 };
    const inputTypes = (Object.keys(inputCounts) as MediaType[]).filter(type => inputCounts[type] > 0);
    const outputType = kind === "video-query" ? "video" : kind === "chat" || kind === "summary" ? "text" : kind;
    const operation = kind === "video-query" ? kind : outputType === "image" && inputCounts.image > 0 ? "edit" : outputType;
    const clean = (value = "") => cleanLogText(value, secrets);
    const parameters = Object.fromEntries(logParameterKeys.flatMap(key => {
        const value = key === "reasoningEffort" && outputType === "text" ? reasoningEffort : request?.options?.[key];
        if (typeof value === "string") return [[key, clean(value)]];
        if (typeof value === "boolean" || value === null || (typeof value === "number" && Number.isFinite(value))) return [[key, value]];
        return [];
    }));
    const summary = {
        id: started.id, accountId: session.userId, operation, model: clean(started.model),
        startedAt: new Date(started.startedAt).toISOString(),
        inputText: clean(request?.prompt ?? request?.messages?.map(({ role, content }) => `${role}: ${content}`).join("\n")),
        parameters,
    };
    const send = (finished?: ModelCallFinished) => {
        if (getCloudWeb() !== adapter || adapter?.getSession().key !== session.key) return;
        const response = finished?.response;
        // 轮询只记录终态，避免每次检查进度都新增一行。
        if (kind === "video-query" && (!finished || response?.taskStatus === "pending")) return;
        const status = finished?.status === "failed" ? "error" : (finished?.status ?? "running");
        const outputCount = status === "success" ? (response?.images ?? Number(Boolean(response?.audio || response?.video?.completed || response?.taskStatus === "completed"))) : 0;
        void cloudRequest("/ai-events", {
            ...summary, status, finishedAt: finished ? new Date(finished.finishedAt).toISOString() : null,
            outputText: clean(response?.text), error: clean(finished?.errorMessage),
            media: { inputCount: inputCounts.image + inputCounts.video + inputCounts.audio, inputTypes, outputCount, outputType },
            usage: callUsage(finished),
        }).catch(() => undefined);
    };
    send();
    return send;
}
