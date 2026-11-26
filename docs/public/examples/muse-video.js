// @videoMaxSeconds 10
/**
 * 使用 New API 的 Muse2API 渠道创建视频任务，等待完成后下载视频。
 * @param {string} prompt 提示词
 * @param {string[]} images 参考图片 data URL
 * @param {File[]} videos 参考视频文件
 * @param {File[]} audios 参考音频文件
 * @param {object} params 画布视频设置
 * @param {string} params.mode 首尾帧（frames）或通用参考（reference）
 * @param {string|number} params.seconds 视频时长，缺省为 6 秒，范围为 4–10 秒
 * @param {string|null} params.size 可选的像素尺寸，如 1280x720
 * @param {string} params.resolution 可选的分辨率，如 720p
 * @param {string} params.ratio 可选的宽高比，如 16:9
 * @param {string} model 渠道模型名称（muse-video）
 * @param {object} http 由 Infinite Canvas 注入的带鉴权请求客户端
 * @param {function} poll 由 Infinite Canvas 注入的轮询函数
 * @param {AbortSignal} [signal] 取消信号
 * @returns {Promise<{blob: Blob}>} 视频文件
 */
async function generateMuseVideo({
    prompt,
    images,
    videos,
    audios,
    params: { mode, seconds, size, resolution, ratio },
    model,
    http,
    poll,
    signal,
}) {
    const requestedSeconds = Number(seconds);
    const validSeconds = Number.isFinite(requestedSeconds) && requestedSeconds !== 0 ? Math.floor(requestedSeconds) : 6;
    const duration = Math.max(4, Math.min(10, validSeconds));
    const form = new FormData();
    form.set("model", model);
    form.set("prompt", prompt);
    form.set("duration", String(duration));
    if (size && size !== "auto") form.set("size", size);
    if (resolution && resolution !== "auto") form.set("resolution", resolution);
    if (ratio && ratio !== "auto") form.set("aspect_ratio", ratio);

    const useFrames = mode === "frames" && images.length <= 2;
    for (const [index, image] of images.entries()) {
        if (!/^data:image\//i.test(image)) throw new Error(`参考图 ${index + 1} 必须是图片 data URL`);
        const response = await fetch(image, { signal });
        const blob = await response.blob();
        if (!blob.size || !blob.type.startsWith("image/")) throw new Error(`参考图 ${index + 1} 无法读取`);
        const subtype = blob.type.split("/")[1].split("+")[0];
        const extension = subtype === "jpeg" ? "jpg" : subtype;
        const field = useFrames ? (index === 0 ? "first_frame" : "last_frame") : "image[]";
        form.append(field, blob, `reference-${index + 1}.${extension}`);
    }
    for (const video of videos) form.append("video[]", video);
    for (const audio of audios) form.append("audio[]", audio);

    const isCompleted = (task) => {
        if (task?.status === "failed" || task?.status === "cancelled" || task?.status === "canceled") {
            throw new Error(task.error?.message || "Muse 视频任务失败或已取消");
        }
        return task?.status === "completed";
    };

    const task = await http.post("/videos", form);
    const completed = isCompleted(task);
    if (typeof task?.id !== "string" || !task.id) throw new Error(task?.error?.message || "New API 未返回视频任务 ID");
    const taskPath = `/videos/${encodeURIComponent(task.id)}`;
    if (!completed) {
        await poll(() => http.get(taskPath), isCompleted, { intervalMs: 5000, timeoutMs: 600000 });
    }
    const blob = await http.get(`${taskPath}/content`, { responseType: "blob" });
    if (!(blob instanceof Blob) || !blob.size) throw new Error("New API 未返回有效的视频文件");
    return { blob };
}

return await generateMuseVideo({ prompt, images, videos, audios, params, model, http, poll, signal });
