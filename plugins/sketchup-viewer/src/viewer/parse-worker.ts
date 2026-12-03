import { buildInstancedScene, toInstancedGLB } from "openskp";

self.onmessage = async ({ data: file }: MessageEvent<Blob>) => {
    try {
        const scene = buildInstancedScene(await file.arrayBuffer());
        if (!scene.meshResources.length) {
            self.postMessage({ error: "这个模型没有可显示的面" });
            return;
        }
        const bytes = toInstancedGLB(scene, { textures: true });
        const glb = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
        self.postMessage({ glb }, { transfer: [glb as ArrayBuffer] });
    } catch (error) {
        console.error("[sketchup-viewer] 解析模型失败", error);
        self.postMessage({ error: "无法打开此 .skp 文件，文件可能已损坏或版本不受支持" });
    }
};
