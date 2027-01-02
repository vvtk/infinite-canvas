import * as tf from "@tensorflow/tfjs";
import type { Report, Size } from "./upscale";

// Vite fingerprints the manifest and its shard separately, including in offline desktop builds.
const models = {
    2: [new URL("../node_modules/@upscalerjs/esrgan-slim/models/x2/model.json", import.meta.url), new URL("../node_modules/@upscalerjs/esrgan-slim/models/x2/group1-shard1of1.bin", import.meta.url)],
    3: [new URL("../node_modules/@upscalerjs/esrgan-slim/models/x3/model.json", import.meta.url), new URL("../node_modules/@upscalerjs/esrgan-slim/models/x3/group1-shard1of1.bin", import.meta.url)],
    4: [new URL("../node_modules/@upscalerjs/esrgan-slim/models/x4/model.json", import.meta.url), new URL("../node_modules/@upscalerjs/esrgan-slim/models/x4/group1-shard1of1.bin", import.meta.url)],
    8: [new URL("../node_modules/@upscalerjs/esrgan-slim/models/x8/model.json", import.meta.url), new URL("../node_modules/@upscalerjs/esrgan-slim/models/x8/group1-shard1of1.bin", import.meta.url)],
};

function surface(width: number, height: number, willReadFrequently = false) {
    const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently });
    if (!context) throw new Error("无法分配画面缓冲区，请释放内存后重试");
    context.imageSmoothingQuality = "high";
    return context;
}

export async function createEnhancer(source: Size, output: Size, scale: keyof typeof models, report: Report) {
    let gpu = false;
    try { gpu = await tf.setBackend("webgl"); } catch { /* Worker 中无法初始化 WebGL 时仍使用相同的模型。 */ }
    if (!gpu && !await tf.setBackend("cpu")) throw new Error("无法初始化本机推理设备");
    // 避免 im2col 把末层高分辨率特征展开为超出 WebGL 纹理尺寸的矩阵。
    if (gpu) tf.env().set("WEBGL_CONV_IM2COL", false);
    await tf.ready();
    report({ phase: "加载模型", backend: gpu ? "GPU" : "CPU" });
    const [manifest, weights] = models[scale];
    const model = await tf.loadLayersModel(manifest.href, { weightUrlConverter: async () => weights.href });
    // 以 3× 的训练块输出作为分块基准，倍率越高，推理块越小；重叠区留出卷积感受野。
    const patch = Math.min(scale === 3 ? 129 : 128, Math.floor(128 * 3 / scale));
    const padding = model.layers.filter(layer => layer.getClassName() === "Conv2D").length;
    const step = patch - padding * 2;
    const tile = surface(patch, patch, true);
    const enlarged = surface(patch * scale, patch * scale);
    const result = surface(output.width, output.height);
    const cols = Math.ceil(source.width / step);
    const rows = Math.ceil(source.height / step);
    const sx = output.width / source.width, sy = output.height / source.height;

    return async (frame: OffscreenCanvas | ImageBitmap, progress: (fraction: number) => void, alpha = false) => {
        result.clearRect(0, 0, output.width, output.height);
        for (let row = 0; row < rows; row++) {
            for (let col = 0; col < cols; col++) {
                const x = col * step, y = row * step;
                const left = Math.max(0, Math.min(x - padding, source.width - patch));
                const top = Math.max(0, Math.min(y - padding, source.height - patch));
                const w = Math.min(source.width, patch), h = Math.min(source.height, patch);
                tile.clearRect(0, 0, w, h);
                tile.drawImage(frame, left, top, w, h, 0, 0, w, h);
                const input = tile.getImageData(0, 0, w, h);
                // ESRGAN Slim (RDN) uses RGB 0..255 on both sides, not normalized tensors.
                const prediction = tf.tidy(() => {
                    const pixels = tf.browser.fromPixels(input, 3).toFloat().expandDims(0);
                    return (model.predict(pixels) as tf.Tensor).clipByValue(0, 255).round().toInt();
                });
                try {
                    const rgb = await prediction.data();
                    const pixels = enlarged.createImageData(w * scale, h * scale);
                    for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
                        pixels.data[j] = rgb[i];
                        pixels.data[j + 1] = rgb[i + 1];
                        pixels.data[j + 2] = rgb[i + 2];
                        pixels.data[j + 3] = 255;
                    }
                    enlarged.putImageData(pixels, 0, 0);
                } finally { prediction.dispose(); }
                const dx = Math.round(x * sx), dy = Math.round(y * sy);
                result.save();
                result.beginPath();
                result.rect(dx, dy, Math.round((x + step) * sx) - dx, Math.round((y + step) * sy) - dy);
                result.clip();
                result.drawImage(enlarged.canvas, 0, 0, w * scale, h * scale, left * sx, top * sy, w * sx, h * sy);
                result.restore();
                progress((row * cols + col + 1) / (rows * cols));
            }
        }
        if (alpha) {
            result.globalCompositeOperation = "destination-in";
            result.drawImage(frame, 0, 0, output.width, output.height);
            result.globalCompositeOperation = "source-over";
        }
        return result.canvas;
    };
}
