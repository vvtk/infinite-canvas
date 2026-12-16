// @videoSettings {"maxSeconds":15,"maxImages":10,"maxVideos":3,"modes":["reference"]}
/**
 * Gemini Omni 1.2 Flash 视频调用脚本。
 * 渠道使用支持 /videos 的服务地址，鉴权由 utils.http 按渠道配置提供。
 * 支持最多 10 张图片、3 段 MP4 视频及音频全能参考，最长 15 秒。
 */
async function main(params) {
    const { model, prompt, images, videos, audios, taskId, options, utils } = params;
    function unwrap(payload) {
        const data = payload.code !== undefined ? payload.data : payload;
        if (taskId && (data?.status === "failed" || data?.status === "cancelled")) {
            return data;
        }
        if (
            payload.error ||
            (payload.code !== undefined && payload.code !== 0 && payload.code !== "0")
        ) {
            const message = typeof payload.error === "string"
                ? payload.error
                : payload.error?.message || payload.message || "video request failed";
            throw new Error(message, { cause: { data: { message } } });
        }
        return data;
    }

    if (taskId) {
        const path = "/videos/" + encodeURIComponent(taskId);
        const state = unwrap(await utils.http.get(path));
        if (state.status === "failed" || state.status === "cancelled") {
            return {
                status: "failed",
                message: typeof state.error === "string" ? state.error : state.error?.message || state.message,
            };
        }
        const url =
            state.video_url ||
            state.result_url ||
            state.url ||
            state.content?.video_url ||
            state.content?.url;
        if (url) {
            return { status: "completed", result: { url } };
        }
        if (state.status === "completed") {
            return {
                status: "completed",
                result: await utils.http.get(path + "/content", { responseType: "blob" }),
            };
        }
        return { status: "pending" };
    }

    if (images.length > 10) {
        const message = "此调用脚本最多支持 10 张参考图，请移除多余图片后重新生成";
        throw new Error(message, { cause: { data: { message } } });
    }
    if (videos.length > 3) {
        const message = "此调用脚本最多支持 3 段参考视频，请移除多余视频后重新生成";
        throw new Error(message, { cause: { data: { message } } });
    }

    const references = { images: [], videos: [], audios: [] };
    const seconds = Math.max(4, Math.min(15, Math.floor(Number(options.seconds) || 6)));
    for (const [type, sources, destination] of [
        ["image", images, references.images],
        ["video", videos, references.videos],
        ["audio", audios, references.audios],
    ]) {
        for (const source of sources) {
            const dataUrl = await utils.toDataUrl(source);
            const match = /^data:([^;,]+);base64,(.+)$/i.exec(dataUrl);
            if (!match || !match[1].toLowerCase().startsWith(type + "/")) {
                const message = "参考素材格式与类型不符，请检查图片、视频或音频原件";
                throw new Error(message, { cause: { data: { message } } });
            }
            if (type === "video" && match[1].toLowerCase() !== "video/mp4") {
                const message = "请使用 MP4 格式的参考视频";
                throw new Error(message, { cause: { data: { message } } });
            }
            destination.push(dataUrl);
        }
    }
    const guidance = [
        "严格遵循用户描述中的主体、动作、镜头、场景、风格与声音要求；以下补充仅用于未明确的细节，不改变原意，不擅自增加剧情。",
        "保持主体身份、外观、服装与场景的跨帧连续性，动作自然，运镜平稳；除非用户明确要求特殊效果，避免闪烁、形变及突兀跳切。",
    ];
    if (images.length) {
        guidance.push("图片按上传顺序编号为参考图 1 至 " + images.length + "；按用户指定用途参考人物、产品、构图或风格，未指定时保持主体外观一致，不自动将图片视为首尾帧或依次拼接。");
    }
    if (videos.length) {
        guidance.push("视频按上传顺序编号为参考视频 1 至 " + videos.length + "；按用户要求参考动作、运镜或节奏，不擅自复制无关人物、场景及字幕，不将多段参考直接拼接。");
    }
    if (audios.length) {
        guidance.push("音频按上传顺序编号为参考音频 1 至 " + audios.length + "；按用户要求参考节奏、声音风格或口播内容，使声音与画面同步，不自动添加转写字幕。");
    }
    if (options.generateAudio === false) {
        guidance.push("输出无声视频，不生成配乐、音效或人声；音频参考仅用于动作和剪辑节奏。");
    }
    const created = unwrap(await utils.http.post("/videos", {
        model,
        prompt: prompt + "\n\n【生成补充要求】\n" + guidance.join("\n"),
        seconds: String(seconds),
        size: options.size || "1280x720",
        ...(references.images.length ? { images: references.images } : {}),
        ...(references.videos.length ? { videos: references.videos } : {}),
        ...(references.audios.length ? { audios: references.audios } : {}),
    }));
    return { id: created.id };
}
