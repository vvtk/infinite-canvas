type EncoderAssets = { classWorkerURL: string; coreURL: string; wasmURL: string };

// 上传插件的资源由页面响应 service worker 消息；不能让 dedicated worker 直接请求这些虚拟路径。
export async function createVideoEncoderAssets(sources: EncoderAssets, signal: AbortSignal) {
    const urls: string[] = [];
    const dispose = () => { for (const url of urls.splice(0)) URL.revokeObjectURL(url); };
    const config = { ...sources };
    try {
        for (const key of ["classWorkerURL", "coreURL", "wasmURL"] as const) {
            signal.throwIfAborted();
            const response = await fetch(sources[key], { signal });
            if (!response.ok) throw new Error(`无法读取视频编码资源 ${key}：HTTP ${response.status}`);
            const blob = await response.blob();
            signal.throwIfAborted();
            const url = URL.createObjectURL(new Blob([blob], { type: key === "wasmURL" ? "application/wasm" : "text/javascript" }));
            urls.push(url);
            config[key] = url;
        }
        return { config, dispose };
    } catch (error) {
        dispose();
        throw error;
    }
}
