import { videoScriptSettingsSchema, type VideoScriptSettings } from "@infinite-canvas/shared/video-settings";
import { limitModelVideoSeconds, readVideoScriptMaxSeconds } from "./video-duration.js";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";

export function assertVideoImageCount(count: number, source: string) {
    const { maxImages } = readVideoScriptSettings(source);
    if (maxImages !== undefined && count > maxImages) {
        throw new ModelExecutionError("MODEL_REFERENCE_MISSING", `此调用脚本最多支持 ${maxImages} 张参考图，当前 ${count} 张，请移除多余图片。`);
    }
}

export function assertVideoReferenceCount(images: number, videos: number, source: string) {
    assertVideoImageCount(images, source);
    const { maxVideos } = readVideoScriptSettings(source);
    if (maxVideos !== undefined && videos > maxVideos) {
        throw new ModelExecutionError("MODEL_REFERENCE_MISSING", `此调用脚本最多支持 ${maxVideos} 段参考视频，当前 ${videos} 段，请移除多余视频。`);
    }
}

export function readVideoScriptSettings(source: string): VideoScriptSettings {
    const firstLine = source.trimStart().split(/\r?\n/, 1)[0].trimEnd();
    const match = /^\/\/[ \t]+@videoSettings[ \t]+(.+)$/.exec(firstLine);
    if (match) {
        try {
            const result = videoScriptSettingsSchema.safeParse(JSON.parse(match[1]));
            if (result.success) return result.data;
        } catch { /* 无效声明沿用宿主默认选项，不执行脚本读取配置。 */ }
    }
    return { maxSeconds: readVideoScriptMaxSeconds(source) };
}

/** 设置面板、Web 请求与本地模型执行共用约束，不修改保存的偏好。 */
export function normalizeVideoScriptOptions<T extends Record<string, unknown>>(options: T, source: string): T {
    const settings = readVideoScriptSettings(source);
    const seconds = settings.maxSeconds === undefined
        ? limitModelVideoSeconds(String(options.seconds ?? "6"), source)
        : String(Math.max(4, Math.min(settings.maxSeconds, Math.floor(Number(options.seconds) || 6))));
    const customResolution = settings.customResolution ?? !settings.resolutions;
    const customSize = settings.customSize ?? !settings.ratios;
    const resolution = customResolution ? options.resolution : allowedValue(options.resolution, settings.resolutions);
    const ratio = customSize ? options.ratio : allowedValue(options.ratio, settings.ratios);
    const mode = allowedValue(options.mode, settings.modes);
    let size = options.size;
    if (resolution !== options.resolution || ratio !== options.ratio || !customSize) {
        size = videoSize(String(resolution), String(ratio));
    }
    return { ...options, seconds, resolution, ratio, mode, size };
}

/** 像素尺寸优先匹配脚本自己的比例，避免被宿主默认预设近似成其他比例。 */
export function matchVideoScriptRatio(size: string | null, resolution: string, settings: VideoScriptSettings) {
    return settings.ratios?.find((ratio) => ratio === size || videoSize(resolution, ratio) === size);
}

function allowedValue(value: unknown, choices?: string[]) {
    return choices && !choices.includes(String(value)) ? choices[0] : value;
}

function videoSize(resolution: string, ratio: string): string | null {
    if (ratio === "auto") return null;
    const [width, height] = ratio.split(":").map(Number);
    const shortSide = Number(resolution.replace(/p$/, ""));
    if (!(width > 0 && height > 0 && shortSide > 0)) return null;
    const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
    return width >= height
        ? `${even(shortSide * width / height)}x${even(shortSide)}`
        : `${even(shortSide)}x${even(shortSide * height / width)}`;
}
