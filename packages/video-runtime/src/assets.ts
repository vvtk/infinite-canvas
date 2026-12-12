import classWorkerURL from "@ffmpeg/ffmpeg/worker?worker&url";
import coreURL from "@ffmpeg/core?url";
import wasmURL from "@ffmpeg/core/wasm?url";

// Vite 开发 worker 的模块导入依赖原始 URL，不能转换为 Blob URL。
export const videoEncoderAssets = { classWorkerURL, coreURL, wasmURL, fetchWorker: false };
