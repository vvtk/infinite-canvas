import { ALL_FORMATS, AppendOnlyStreamTarget, BlobSource, Conversion, Input, Mp4OutputFormat, Output, Quality, getFirstEncodableVideoCodec } from "mediabunny";
import type { Report, Size, UpscaleInput } from "./upscale";
import type { createEnhancer } from "./esrgan";

const quality = new Quality("high");

export async function checkVideoEncoder(size: Size) {
    if (typeof OffscreenCanvas === "undefined" || typeof VideoEncoder === "undefined") {
        throw new Error("当前环境不支持本地视频编码，请使用支持 WebCodecs 的浏览器或桌面端");
    }
    const codec = await getFirstEncodableVideoCodec(["avc", "hevc", "av1", "vp9"], { ...size, quality });
    if (!codec) throw new Error(`本机不支持 ${size.width} × ${size.height} 视频编码，请选择其他分辨率`);
    return codec;
}

export async function processVideo({ blob, source, output: size, scale, ai }: UpscaleInput, report: Report) {
    report({ phase: "检查视频编码" });
    const codec = await checkVideoEncoder(size);
    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    try {
        const video = await input.getPrimaryVideoTrack();
        if (!video || !await video.canDecode()) throw new Error("本机无法解码原视频");
        if (await video.getDisplayWidth() !== source.width || await video.getDisplayHeight() !== source.height) throw new Error("视频尺寸已变化，请重新选择原视频");
        const audio = await input.getPrimaryAudioTrack();
        const { packetCount } = await video.computePacketStats();
        if (!packetCount) throw new Error("原视频没有可用帧");
        // 只保留已压缩的 MP4 分片；解码帧在 process 返回后即交回 Mediabunny。
        const parts: Blob[] = [];
        const target = new AppendOnlyStreamTarget(new WritableStream<Uint8Array>({
            write(chunk) { parts.push(new Blob([chunk as Uint8Array<ArrayBuffer>])); },
        }));
        const output = new Output({ format: new Mp4OutputFormat({ fastStart: "fragmented" }), target });
        const frameSize = ai ? source : size;
        const frame = new OffscreenCanvas(frameSize.width, frameSize.height).getContext("2d", { alpha: false });
        if (!frame) throw new Error("无法分配视频缓冲区，请释放内存后重试");
        frame.imageSmoothingQuality = "high";
        let enhance: Awaited<ReturnType<typeof createEnhancer>> | undefined;
        let frames = 0;
        const phase = ai ? "逐帧增强并编码" : "放大并编码视频";
        const update = (fraction: number) => report({ phase, progress: Math.min(1, (frames + fraction) / packetCount) });
        const conversion = await Conversion.init({
            input, output, tracks: "primary", showWarnings: false,
            video: {
                codec, quality, forceTranscode: true, allowTransformationMetadata: false,
                processedWidth: size.width, processedHeight: size.height,
                async process(sample) {
                    sample.draw(frame, 0, 0, frameSize.width, frameSize.height);
                    const result = enhance ? await enhance(frame.canvas, update) : frame.canvas;
                    if (!enhance) update(1);
                    frames++;
                    return result;
                },
            },
            // 指定音频 quality 会强制重编码并重排非连续时间戳，兼容 MP4 的音轨应直接复用。
            audio: audio ? {} : { discard: true },
        });
        if (!conversion.isValid || !conversion.utilizedTracks.includes(video)) throw new Error("本机无法以目标尺寸编码该视频");
        if (audio && !conversion.utilizedTracks.includes(audio)) throw new Error("无法保留原视频主音轨");
        if (ai) {
            report({ phase: "加载模型" });
            const { createEnhancer } = await import("./esrgan");
            enhance = await createEnhancer(source, size, scale, report);
        }
        update(0);
        await conversion.execute();
        if (!frames || !parts.length) throw new Error("视频输出为空");
        return new Blob(parts, { type: "video/mp4" });
    } finally { input.dispose(); }
}
