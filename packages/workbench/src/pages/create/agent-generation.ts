import { generationDefaults } from "@workbench/features/llmroam/system-channel";
import { resolveVideoSettings } from "@workbench/hooks/use-video-settings";
import { clampVideoSeconds, computeMediaSize, computeVideoSize } from "@workbench/lib/media-size";
import { storage } from "@workbench/services/storage/runtime";
import { readImageBlob } from "@workbench/services/image-storage";
import type { AudioLog, CreateLog, ImageLog, VideoLog } from "@workbench/services/create/logs";
import { getModelConfigIssue, selectableModelsByCapability, type AiConfig } from "@workbench/stores/use-config-store";
import type { ReferenceImage } from "@workbench/types/image";
import type { CreateGeneration } from "./use-create-generation";
import { collectCreateAgentImages, describeAgentImage, type CreateAgentImage } from "./create-agent-images";

type GenerationKind = "image" | "video" | "audio";
export function draftValues(kind: GenerationKind | null, input: unknown, config: AiConfig): Partial<AiConfig> {
    if (!kind) return {};
    const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const values: Partial<AiConfig> = {};
    const model = typeof raw.model === "string" ? raw.model : "";
    if (model && selectableModelsByCapability(config, kind).includes(model)) {
        if (kind === "image") values.imageModel = model;
        else if (kind === "video") values.videoModel = model;
        else values.audioModel = model;
    }
    if (kind === "image") {
        if (typeof raw.quality === "string" && raw.quality) values.quality = raw.quality;
        if (typeof raw.ratio === "string" && raw.ratio) values.size = computeMediaSize(typeof raw.scale === "string" ? raw.scale : "auto", raw.ratio);
        if (typeof raw.count === "number" && Number.isFinite(raw.count)) values.count = String(Math.max(1, Math.min(10, Math.floor(raw.count))));
    } else if (kind === "video") {
        const resolution = typeof raw.resolution === "string" ? raw.resolution : undefined;
        if (resolution) values.vquality = resolution;
        if (typeof raw.ratio === "string" && raw.ratio) values.videoSize = computeVideoSize(resolution ?? "720", raw.ratio);
        if (typeof raw.seconds === "number" && Number.isFinite(raw.seconds)) values.videoSeconds = clampVideoSeconds(String(raw.seconds));
        if (typeof raw.generateAudio === "boolean") values.videoGenerateAudio = String(raw.generateAudio);
        if (typeof raw.watermark === "boolean") values.videoWatermark = String(raw.watermark);
        if (raw.mode === "frames" || raw.mode === "reference") values.videoMode = raw.mode;
    } else {
        if (typeof raw.voice === "string" && raw.voice) values.audioVoice = raw.voice;
        if (typeof raw.format === "string" && raw.format) values.audioFormat = raw.format;
        if (typeof raw.speed === "string" && raw.speed) values.audioSpeed = raw.speed;
    }
    return values;
}

export function generationParameters(kind: GenerationKind, config: AiConfig): Partial<AiConfig> {
    const { model, quality, size, count, background, videoSize, vquality, videoSeconds, videoGenerateAudio, videoWatermark, videoMode, audioVoice, audioFormat, audioSpeed, audioInstructions } = config;
    if (kind === "image") return { imageModel: model, quality, size, count, background };
    if (kind === "video") return { videoModel: model, videoSize, vquality, videoSeconds, videoGenerateAudio, videoWatermark, videoMode };
    return { audioModel: model, audioVoice, audioFormat, audioSpeed, audioInstructions };
}

type GenerationReceipt = { ok: false; error: string; logId?: string }
    | { ok: true; kind: GenerationKind; logId: string; images: ReturnType<typeof describeAgentImage>[]; message: string };
export type AutoGenerate = (kind: GenerationKind, input: { prompt: string; model?: string }, references: ReferenceImage[], callId: string, signal?: AbortSignal) => Promise<GenerationReceipt>;

// 由发起任务直接等待生成回执；页面挂载、切换和历史恢复都不触发提交。
export function automaticGeneration(generation: CreateGeneration, config: AiConfig, sessionId: string, signal: AbortSignal,
    images: CreateAgentImage[], record: (callId: string, log: CreateLog, references: ReferenceImage[], input: Parameters<AutoGenerate>[1]) => Promise<void>): AutoGenerate {
    const receipts = new Map<string, Promise<GenerationReceipt>>();
    let blocked = false;
    const execute: AutoGenerate = async (kind, input, references, callId, caller) => {
        const active = caller ? AbortSignal.any([signal, caller]) : signal;
        active.throwIfAborted();
        if (blocked) return { ok: false, error: "本轮生成已中断，请先核对创作记录，不能重复提交。" };
        const values = draftValues(kind, input, config);
        const key = `${kind}Model` as const;
        const model = values[key] || config[key];
        if (!input.prompt.trim() || input.model && !values[key] || !model || getModelConfigIssue(config, model)) {
            return { ok: false, error: "提示词或生成模型不可用，未提交。请核对模型列表和渠道配置。" };
        }
        const defaults = model === config[key] ? config : generationDefaults(config, model, kind);
        const draft = { ...defaults, ...values, model };
        const video = kind === "video" ? resolveVideoSettings(draft) : undefined;
        const max = video?.settings.maxImages;
        if (max !== undefined && references.length > max) return { ok: false, error: `最多支持 ${max} 张参考图，未提交。` };
        for (const ref of references) {
            if (!ref.storageKey) continue;
            try { await readImageBlob(ref.storageKey, ref.url || ref.dataUrl, { signal: active }); }
            catch { active.throwIfAborted(); return { ok: false, error: `参考图无法读取：${ref.name}，未提交。` }; }
        }
        let id: string | undefined;
        const generate = kind === "image" ? generation.generateImage : kind === "video" ? generation.generateVideo : generation.generateAudio;
        try {
            active.throwIfAborted();
            await generate({ prompt: input.prompt.trim(), references, sessionId, signal: active,
                overrides: generationParameters(kind, video?.config ?? draft),
                async onLog(log) {
                    id = log.id;
                    await record(callId, log, references, input);
                    active.throwIfAborted();
                },
            });
            active.throwIfAborted();
            const stored = !id ? null : kind === "image" ? await storage.imageRecords.getItem<ImageLog>(id)
                : kind === "video" ? await storage.videoRecords.getItem<VideoLog>(id) : await storage.audioRecords.getItem<AudioLog>(id);
            if (id && stored && ("images" in stored ? stored.images.length : "video" in stored ? stored.video : "audio" in stored && stored.audio)) {
                const results = collectCreateAgentImages(sessionId, [], [{ ...stored, kind } as CreateLog]).filter(item => item.source === "result");
                images.unshift(...results);
                return { ok: true, kind, logId: id, images: results.map(describeAgentImage), message: "生成已完成，已写入创作记录。" };
            }
            blocked = true;
            const error = stored && ("slots" in stored ? stored.slots.find(slot => slot.error)?.error : stored.error);
            return { ok: false, logId: id, error: error || "未取得生成结果，请先核对创作记录，不要重复提交。" };
        } catch {
            active.throwIfAborted();
            blocked = true;
            return { ok: false, logId: id, error: "生成或记录保存未确认，请核对创作记录，不要重复提交。" };
        }
    };
    // 视频和音频沿用同一会话的生成锁；同一步并行发来的调用依次交给它，避免后一个被直接丢弃。
    let media: Promise<GenerationReceipt> | undefined;
    return (...args) => {
        const [kind, , , id] = args;
        const existing = receipts.get(id);
        if (existing) return existing;
        const result = kind !== "image" && media ? media.then(() => execute(...args)) : execute(...args);
        if (kind !== "image") media = result;
        receipts.set(id, result);
        return result;
    };
}
