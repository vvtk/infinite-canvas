import type { Progress, UpscaleEvent, UpscaleInput } from "./upscale";

const send = (data: UpscaleEvent) => self.postMessage(data);
let phase = "读取素材";
function report(event: Progress) {
    phase = event.phase;
    send(event);
}

async function processImage({ blob, source, output, scale }: UpscaleInput) {
    const bitmap = await createImageBitmap(blob);
    try {
        if (bitmap.width !== source.width || bitmap.height !== source.height) throw new Error("图片尺寸已变化，请重新选择原图");
        report({ phase: "加载模型" });
        const { createEnhancer } = await import("./esrgan");
        const enhance = await createEnhancer(source, output, scale, report);
        report({ phase: "增强画面细节", progress: 0 });
        const canvas = await enhance(bitmap, progress => report({ phase: "增强画面细节", progress }), true);
        report({ phase: "编码 PNG" });
        return await canvas.convertToBlob({ type: "image/png" });
    } finally { bitmap.close(); }
}

self.onmessage = async ({ data }: MessageEvent<UpscaleInput>) => {
    try {
        const result = data.video
            ? await (await import("./upscale-video")).processVideo(data, report)
            : await processImage(data);
        send({ result });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const cause = /out of memory|allocation failed|context lost|webgl.*lost/i.test(message) ? "内存或显存不足，请释放资源后重试" : message;
        send({ error: `${phase}失败：${cause}` });
    }
};
