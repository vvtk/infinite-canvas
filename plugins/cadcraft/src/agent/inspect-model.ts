import { disposeModel, glbPartNames, loadLocalGlb, modelStats } from "@infinite-canvas/plugin-sdk/local-model";

export async function inspectGlb(bytes: ArrayBuffer, signal: AbortSignal) {
    signal.throwIfAborted();
    const header = new DataView(bytes);
    if (bytes.byteLength < 12 || header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== bytes.byteLength) {
        throw new Error("文件不是有效的 GLB 2.0，或文件内容不完整。");
    }
    const gltf = await loadLocalGlb(bytes);
    try {
        signal.throwIfAborted();
        return modelStats(gltf.scene, glbPartNames(gltf));
    } finally {
        for (const scene of gltf.scenes) disposeModel(scene);
    }
}
