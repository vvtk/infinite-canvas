import { disposeModel, glbPartNames, loadLocalGlb, modelHorizontalSurfaces, modelStats, projectModelEdges, sectionModelAtHeights, type ModelProjectionBounds } from "@infinite-canvas/plugin-sdk/local-model";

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

export function inspectGlbElevations(bytes: ArrayBuffer, minimumAreaM2: number, signal: AbortSignal) {
    return withGlb(bytes, signal, async ({ scene }) => ({
        unit: "m" as const,
        surfaces: await modelHorizontalSurfaces(scene, minimumAreaM2, signal),
    }));
}

export function sectionGlb(bytes: ArrayBuffer, heightsM: readonly number[], signal: AbortSignal) {
    return withGlb(bytes, signal, ({ scene }) => sectionModelAtHeights(scene, heightsM, signal));
}

export function projectGlb(
    bytes: ArrayBuffer, view: Parameters<typeof projectModelEdges>[1], signal: AbortSignal,
    parts?: string[], boundsM?: ModelProjectionBounds,
) {
    return withGlb(bytes, signal, gltf => {
        if (!parts?.length) return projectModelEdges(gltf.scene, view, signal, undefined, boundsM);
        const names = glbPartNames(gltf);
        const selected = new Set(parts);
        const roots = new Set<(typeof gltf.scene.children)[number]>();
        const missing = new Set(parts);
        gltf.scene.traverseVisible(object => {
            if (object === gltf.scene) return;
            const name = names.get(object) ?? object.name;
            if (selected.has(name)) {
                roots.add(object);
                missing.delete(name);
            }
        });
        if (missing.size) throw new Error(`找不到以下模型部件：${[...missing].join("、")}。请使用检查 GLB 回执中的完整部件名。`);
        return projectModelEdges(gltf.scene, view, signal, object => {
            for (let ancestor: typeof object | null = object; ancestor; ancestor = ancestor.parent) {
                if (roots.has(ancestor)) return true;
            }
            return false;
        }, boundsM);
    });
}
