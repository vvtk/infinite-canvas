import type { CallScript } from "@infinite-canvas/shared/models";

export const museVideoScript: CallScript = {
    id: "muse-video",
    name: "Muse v1 协议视频",
    description: "New API Muse2API 渠道。支持首尾帧、多图参考及音视频素材，由宿主查询任务并鉴权下载成品。",
    capability: "video",
    source: String.raw`// @videoMaxSeconds 10
/**
 * SDK v1 调用脚本：New API Muse2API 渠道，服务地址填写网关地址 /v1。
 * 由宿主调用 main(params)。创建返回任务 ID，后续调用以 taskId 查询并下载成品。
 */
async function main(params) {
    const { model, prompt, images, videos, audios, taskId, options, utils } = params;
    if (taskId) {
        const path = "/videos/" + encodeURIComponent(taskId);
        const state = await utils.http.get(path);
        if (["failed", "cancelled", "canceled"].includes(state.status)) {
            return { status: "failed", error: state.error || { message: "Muse 视频任务失败或已取消" } };
        }
        if (state.status !== "completed") {
            return { status: "pending" };
        }
        // 使用同一渠道鉴权下载，不能把成品路径当作公开 URL 返回。
        const blob = await utils.http.get(path + "/content", { responseType: "blob" });
        if (!(blob instanceof Blob) || !blob.size || blob.type.includes("json") || blob.type.startsWith("text/")) {
            throw new Error("New API 未返回有效的视频文件");
        }
        return { status: "completed", result: { blob } };
    }
    const seconds = Math.floor(Number(options.seconds) || 6);
    const form = new FormData();
    form.set("model", model);
    form.set("prompt", prompt);
    form.set("duration", String(Math.max(4, Math.min(10, seconds))));
    if (options.size && options.size !== "auto") form.set("size", options.size);
    if (options.resolution && options.resolution !== "auto") form.set("resolution", options.resolution);
    if (options.ratio && options.ratio !== "auto") form.set("aspect_ratio", options.ratio);
    const frames = options.mode === "frames" && images.length <= 2;
    for (const [index, image] of images.entries()) {
        const blob = await utils.toBlob(image);
        if (!blob.size || !blob.type.startsWith("image/")) throw new Error("无法读取参考图片");
        const extension = blob.type.split("/")[1].split("+")[0];
        form.append(frames ? index === 0 ? "first_frame" : "last_frame" : "image[]", blob, "reference-" + (index + 1) + "." + extension);
    }
    for (const [index, video] of videos.entries()) {
        form.append("video[]", await utils.toBlob(video), "video-" + (index + 1));
    }
    for (const [index, audio] of audios.entries()) {
        form.append("audio[]", await utils.toBlob(audio), "audio-" + (index + 1));
    }
    const created = await utils.http.post("/videos", form);
    if (typeof created.id !== "string" || !created.id) throw new Error(created.error?.message || "New API 未返回视频任务 ID");
    return { id: created.id };
}`,
};
