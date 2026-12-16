import type { CallScript } from "@infinite-canvas/shared/models";
import { createCallScriptSource } from "./template.js";

export const geminiOmniVideoScript: CallScript = {
    id: "gemini-omni-video",
    name: "Gemini Omni 协议视频",
    description: "创建：POST /v1beta/interactions\n查询：GET /v1beta/interactions/{id}\n支持文生视频和最多 6 张图片全能参考，最长 15 秒。",
    logo: "/icons/gemini.svg",
    capability: "video",
    source: '// @videoSettings {"maxSeconds":15,"maxImages":6,"modes":["reference"]}\n' + createCallScriptSource("video", String.raw`const { model, baseUrl, apiKey, prompt, images, videos, audios, taskId, options, utils } = params;
const root = baseUrl.replace(/\/+$/, "").replace(/\/v1(?:beta)?$/, "");
const endpoint = root + "/v1beta/interactions";
const headers = {
    "x-goog-api-key": apiKey,
    "Content-Type": "application/json",
};

if (taskId) {
    const state = await utils.request({
        method: "get",
        url: endpoint + "/" + encodeURIComponent(taskId),
        headers,
    });
    if (state.status === "in_progress") {
        return { status: "pending" };
    }
    if (state.status !== "completed") {
        return {
            status: "failed",
            message: state.error?.message || "Gemini Omni 视频任务状态：" + (state.status || "未知"),
        };
    }
    const video = state.steps
        ?.filter((step) => step.type === "model_output")
        .flatMap((step) => step.content ?? [])
        .findLast((part) => part.type === "video" && part.data);
    if (!video) {
        return { status: "failed", message: "Gemini Omni 没有返回视频内容" };
    }
    return {
        status: "completed",
        result: await utils.toBlob("data:" + (video.mime_type || "video/mp4") + ";base64," + video.data),
    };
}

if (videos.length || audios.length) {
    const message = "此调用脚本支持图片参考，请移除视频和音频参考后重新生成";
    throw new Error(message, { cause: { data: { message } } });
}

if (images.length > 6) {
    const message = "此调用脚本最多支持 6 张参考图，请移除多余图片后重新生成";
    throw new Error(message, { cause: { data: { message } } });
}

const input = [];
const seconds = Math.max(4, Math.min(15, Math.floor(Number(options.seconds) || 6)));
for (const image of images) {
    const dataUrl = await utils.toDataUrl(image);
    const match = /^data:(image\/[^;,]+);base64,(.+)$/i.exec(dataUrl);
    if (!match) {
        throw new Error("MODEL_REFERENCE_MISSING");
    }
    input.push({
        type: "image",
        mime_type: match[1],
        data: match[2],
    });
}
input.push({ type: "text", text: prompt });

const created = await utils.request({
    method: "post",
    url: endpoint,
    headers,
    data: {
        model: model.replace(/^models\//, ""),
        input,
        background: true,
        store: true,
        response_format: {
            type: "video",
            aspect_ratio: options.ratio,
            duration: seconds + "s",
            resolution: options.resolution,
        },
    },
});
return { id: created.id };`),
};
