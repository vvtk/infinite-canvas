import { disposeModel, glbPartNames, loadLocalGlb, modelStats, projectModelEdges } from "@infinite-canvas/plugin-sdk/local-model";

async function withGlb<T>(bytes: ArrayBuffer, signal: AbortSignal, use: (gltf: Awaited<ReturnType<typeof loadLocalGlb>>) => T | Promise<T>) {
    signal.throwIfAborted();
    const header = new DataView(bytes);
    if (bytes.byteLength < 12 || header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== bytes.byteLength) {
        throw new Error("文件不是有效的 GLB 2.0，或文件内容不完整。");
    }
    const gltf = await loadLocalGlb(bytes);
    try {
        signal.throwIfAborted();
        return await use(gltf);
    } finally {
        for (const scene of gltf.scenes) disposeModel(scene);
    }
}

export function inspectGlb(bytes: ArrayBuffer, signal: AbortSignal) {
    return withGlb(bytes, signal, gltf => modelStats(gltf.scene, glbPartNames(gltf)));
}

export function projectGlb(bytes: ArrayBuffer, view: Parameters<typeof projectModelEdges>[1], signal: AbortSignal) {
    return withGlb(bytes, signal, gltf => projectModelEdges(gltf.scene, view, signal));
}
