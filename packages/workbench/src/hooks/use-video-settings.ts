import { normalizeVideoScriptOptions, readVideoScriptSettings } from "@infinite-canvas/model-runtime/video-settings";
import { clampVideoSeconds, inferVideoRatio, parseVideoResolution } from "@workbench/lib/media-size";
import { useCallScriptStore } from "@workbench/stores/use-call-script-store";
import { getModelConfigIssue, resolveModelRequestConfig, type AiConfig } from "@workbench/stores/use-config-store";

export function resolveVideoSettings(config: AiConfig) {
    const model = config.model || config.videoModel;
    const source = getModelConfigIssue(config, model) ? "" : resolveModelRequestConfig(config, model).script;
    const settings = readVideoScriptSettings(source);
    const options = normalizeVideoScriptOptions({
        seconds: clampVideoSeconds(config.videoSeconds),
        resolution: `${parseVideoResolution(config.vquality)}p`,
        ratio: inferVideoRatio(config.videoSize || "auto"),
        size: config.videoSize === "auto" ? null : config.videoSize,
        mode: config.videoMode === "reference" ? "reference" : "frames",
    }, source);
    return {
        settings,
        config: {
            ...config,
            videoSeconds: options.seconds,
            vquality: options.resolution.replace(/p$/, ""),
            videoSize: options.size ?? "auto",
            videoMode: options.mode,
        },
    };
}

export function useVideoSettings(config: AiConfig) {
    useCallScriptStore();
    return resolveVideoSettings(config);
}
