import { extractModelEdges, disposeModel, glbPartNames, loadLocalGlb, modelHorizontalSurfaces, modelStats, projectModelEdges, sectionModelAtHeights, sectionModelWithFurniture, type ModelProjectionBounds } from "@infinite-canvas/plugin-sdk/local-model";

type ModelObject = Parameters<typeof modelStats>[0];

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
    return withGlb(bytes, signal, ({ scene }) => {
        const { parts, ...stats } = modelStats(scene);
        return stats;
    });
}

export function listGlbParts(bytes: ArrayBuffer, signal: AbortSignal, match?: string) {
    return withGlb(bytes, signal, gltf => {
        const names = glbPartNames(gltf);
        const parts = new Set<string>();
        const query = match?.toLowerCase();
        gltf.scene.traverseVisible(object => {
            if (object === gltf.scene) return;
            const name = names.get(object) ?? object.name;
            if (name && (!query || name.toLowerCase().includes(query))) parts.add(name);
        });
        return { parts: [...parts] };
    });
}

export function inspectGlbElevations(bytes: ArrayBuffer, minimumAreaM2: number, signal: AbortSignal) {
    return withGlb(bytes, signal, async gltf => {
        const furniture = furnitureRoots(gltf);
        return {
            unit: "m" as const,
            surfaces: await modelHorizontalSurfaces(gltf.scene, minimumAreaM2, signal, mesh => !isInside(mesh, furniture)),
        };
    });
}

export function sectionGlb(bytes: ArrayBuffer, heightsM: readonly number[], signal: AbortSignal) {
    return withGlb(bytes, signal, ({ scene }) => sectionModelAtHeights(scene, heightsM, signal));
}

export function sectionGlbWithFurniture(
    bytes: ArrayBuffer, cuts: Parameters<typeof sectionModelWithFurniture>[1], floorElevationsM: readonly number[],
    signal: AbortSignal, parts?: string[],
) {
    return withGlb(bytes, signal, gltf => sectionModelWithFurniture(gltf.scene, cuts, floorElevationsM, furnitureRoots(gltf, parts), signal));
}

function furnitureRoots(gltf: Awaited<ReturnType<typeof loadLocalGlb>>, parts?: readonly string[]) {
    const names = glbPartNames(gltf);
    const roots = new Map<ModelObject, string>();
    const missing = new Set(parts);
    gltf.scene.traverseVisible(object => {
        if (object === gltf.scene) return;
        const name = names.get(object) ?? object.name;
        if (!(parts ? parts.includes(name) : isFurnitureName(name))) return;
        missing.delete(name);
        if (!isInside(object, roots)) roots.set(object, name);
    });
    if (missing.size) throw new Error(`找不到家具部件：${[...missing].join("、")}。请用 cad_list_model_parts 查询完整部件名。`);
    return roots;
}

function isInside(object: ModelObject, roots: ReadonlyMap<ModelObject, string>) {
    for (let ancestor: ModelObject | null = object; ancestor; ancestor = ancestor.parent) {
        if (roots.has(ancestor)) return true;
    }
    return false;
}

function isFurnitureName(name: string) {
    if (/(?:\.?glb(?:_\d+)?$|建筑|楼板|墙体|隔墙|外墙|幕墙|楼梯|楼层|屋面|全楼|各层|至[一二三四五六七八九十\d]+层)/i.test(name)) return false;
    return /桌|椅|凳|沙发|床|衣柜|鞋柜|餐边柜|书柜|储物柜|吊柜|地柜|矮柜|柜体|边柜|高柜|吧台|茶几|书架|置物架|\b(?:tables?|desks?|chairs?|stools?|sofas?|couches?|benches?|beds?|cabinets?|shelves|shelving|bookcases?|armchairs?|wardrobes?|ottomans?)\b/i
        .test(name.replaceAll("_", " "));
}

function partFilter(gltf: Awaited<ReturnType<typeof loadLocalGlb>>, parts?: string[]) {
    if (!parts?.length) return;
    const names = glbPartNames(gltf);
    const roots = new Map<ModelObject, string>();
    const selected = new Set(parts);
    const missing = new Set(parts);
    gltf.scene.traverseVisible(object => {
        if (object === gltf.scene) return;
        const name = names.get(object) ?? object.name;
        if (selected.has(name)) {
            roots.set(object, name);
            missing.delete(name);
        }
    });
    if (missing.size) throw new Error(`找不到以下模型部件：${[...missing].join("、")}。请用 cad_list_model_parts 查询完整部件名。`);
    return (object: ModelObject) => isInside(object, roots);
}

export function extractGlbEdges(bytes: ArrayBuffer, signal: AbortSignal, parts?: string[]) {
    return withGlb(bytes, signal, gltf => extractModelEdges(gltf.scene, signal, partFilter(gltf, parts)));
}

export function projectGlb(
    bytes: ArrayBuffer, view: Parameters<typeof projectModelEdges>[1], signal: AbortSignal,
    parts?: string[], boundsM?: ModelProjectionBounds,
) {
    return withGlb(bytes, signal, gltf => projectModelEdges(gltf.scene, view, signal, partFilter(gltf, parts), boundsM));
}
