import { Box3, InstancedMesh, Line, Mesh, Object3D, Vector3 } from "three";

export type InspectionTarget = "selection" | { name: string } | { names: string[] };

type ModelInspection = ReturnType<typeof modelStats> & { partName: string | null };
type PartInspection = { unit: string; partBounds: { partName: string; measurement: ReturnType<typeof readBounds> }[]; missingParts: string[] };

export function inspectLoadedModel(root: Object3D, names: ReadonlyMap<Object3D, string>, target?: InspectionTarget, selection?: Object3D): ModelInspection | PartInspection {
    if (!target) return { partName: null, ...modelStats(root, names) };
    if (target === "selection") {
        if (!selection) throw new Error("当前没有选中的构件。请在查看器中选择构件，或指定构件名称。");
        return { partName: names.get(selection) || selection.name || "未命名对象", ...modelStats(selection, names) };
    }
    const matches = new Map<string, Object3D[]>(("names" in target ? target.names : [target.name]).map(name => [name, []]));
    root.traverse(object => {
        if (object !== root) matches.get(names.get(object) ?? object.name)?.push(object);
    });
    if ("names" in target) {
        const partBounds = [...matches].flatMap(([partName, objects]) => objects.map(object => ({ partName, measurement: readBounds(object) })));
        const missingParts = [...matches].filter(([, objects]) => !objects.length).map(([name]) => name);
        return { unit: "m", partBounds, missingParts };
    }
    const objects = matches.get(target.name)!;
    if (!objects.length) throw new Error(`找不到名为「${target.name}」的构件。`);
    if (objects.length > 1) throw new Error(`找到 ${objects.length} 个名为「${target.name}」的构件。请用 target.names 读取各自的坐标，或在查看器中选中要测量的构件。`);
    return { partName: target.name, ...modelStats(objects[0], names) };
}

function readBounds(root: Object3D) {
    root.updateWorldMatrix(true, false);
    const bounds = new Box3().setFromObject(root);
    const dimensions = bounds.getSize(new Vector3()).toArray();
    if (bounds.isEmpty() || !dimensions.every(Number.isFinite) || !dimensions.some(value => value > 0)) {
        return null;
    }
    return { dimensions, bounds: { min: bounds.min.toArray(), max: bounds.max.toArray() } };
}

export function modelStats(root: Object3D, names?: ReadonlyMap<Object3D, string>) {
    const measurement = readBounds(root);
    if (!measurement) throw new Error("模型没有有效的几何尺寸。");
    let meshes = 0, triangles = 0, lineSegments = 0;
    const parts = new Set<string>();
    root.traverse(object => {
        const name = names?.get(object) ?? object.name;
        if (object !== root && name) parts.add(name);
        if (!(object instanceof Mesh || object instanceof Line)) return;
        const geometry = object.geometry;
        const count = geometry.index?.count ?? geometry.getAttribute("position")?.count ?? 0;
        if (object instanceof Mesh) {
            const instances = object instanceof InstancedMesh ? object.count : 1;
            meshes += instances;
            triangles += Math.floor(count / 3) * instances;
        } else {
            lineSegments += "isLineSegments" in object ? Math.floor(count / 2) : Math.max(0, count - 1) + Number("isLineLoop" in object);
        }
    });
    return {
        unit: "m", ...measurement,
        meshes, triangles, lineSegments, parts: [...parts],
    };
}
