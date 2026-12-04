import { buildInstancedScene, toInstancedGLB } from "openskp";
import { NoSketchUpFacesError, writeSketchUp, type SketchUpExport } from "./write-sketchup";

export type ConversionRequest = { format: "glb"; file: Blob } | { format: "skp"; model: SketchUpExport };

self.onmessage = async ({ data: request }: MessageEvent<ConversionRequest>) => {
    try {
        let output: Uint8Array;
        if (request.format === "skp") {
            output = await writeSketchUp(request.model);
        } else {
            const scene = buildInstancedScene(await request.file.arrayBuffer());
            if (!scene.meshResources.length) {
                self.postMessage({ error: "这个模型没有可显示的面" });
                return;
            }
            output = toInstancedGLB(scene, { textures: true });
        }
        const bytes = output.byteOffset === 0 && output.byteLength === output.buffer.byteLength ? output.buffer : output.slice().buffer;
        self.postMessage({ bytes }, { transfer: [bytes as ArrayBuffer] });
    } catch (error) {
        console.error("[sketchup-viewer] 转换模型失败", error);
        const message = request.format === "glb" ? "无法打开此 .skp 文件，文件可能已损坏或版本不受支持"
            : error instanceof NoSketchUpFacesError ? error.message : "无法导出此 GLB 为 SKP，请重试";
        self.postMessage({ error: message });
    }
};
