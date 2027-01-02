import { modelScale, type Progress, type Size } from "@infinite-canvas/video-runtime/upscale";
import { storage } from "@workbench/services/storage/runtime";
import { resolveUpscaleSize } from "./canvas-image-data";

type Backend = NonNullable<Progress["backend"]> | "视频编码";
type Work = { key: string; units: number; ai: boolean };
const backendKey = "canvas-upscale:backend";

// 历史速度只存在设备偏好中。AI 按输入像素和模型倍率，普通转码按输出像素；视频额外按时长折算。
export function upscaleWork(source: Size, target: number, ai: boolean, video: boolean, duration?: number): Work {
    const scale = modelScale(target / Math.max(source.width, source.height));
    const size = ai ? source : resolveUpscaleSize(source.width, source.height, target, video);
    const units = size.width * size.height * (video ? duration || 0 : 1);
    return { key: `canvas-upscale:${video ? "video" : "image"}:${ai ? scale : "standard"}`, units, ai };
}

export async function readUpscaleEstimate(work: Work) {
    const backend = work.ai ? await storage.preferences.getItem<Backend>(backendKey) : "视频编码";
    const rate = backend && await storage.preferences.getItem<number>(`${work.key}:${backend}`);
    const seconds = rate ? work.units / rate : 0;
    return { backend, seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : undefined };
}

export async function recordUpscaleSpeed(work: Work, backend: Backend | undefined, seconds: number) {
    if (!work.units || !Number.isFinite(work.units) || !(seconds > 0)) return;
    if (backend) await storage.preferences.setItem(backendKey, backend);
    await storage.preferences.setItem(`${work.key}:${backend ?? "视频编码"}`, work.units / seconds);
}

export function formatUpscaleTime(seconds: number) {
    const total = Math.ceil(seconds);
    if (total < 60) return `${total} 秒`;
    const minutes = Math.floor(total / 60);
    if (minutes < 60) return `${minutes} 分${total % 60 ? ` ${total % 60} 秒` : ""}`;
    return `${Math.floor(minutes / 60)} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ""}`;
}
