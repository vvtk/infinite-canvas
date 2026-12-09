import { Box3, InstancedMesh, Line, Mesh, Object3D, Vector3 } from "three";

export type InspectionTarget = "selection" | { name: string };

export function inspectLoadedModel(root: Object3D, names: ReadonlyMap<Object3D, string>, target?: InspectionTarget, selection?: Object3D) {
    if (!target) return { partName: null, ...modelStats(root, names) };
    if (target === "selection") {
        if (!selection) throw new Error("当前没有选中的构件。请在查看器中选择构件，或指定构件名称。");
        return { partName: names.get(selection) || selection.name || "未命名对象", ...modelStats(selection, names) };
    }
    const matches: Object3D[] = [];
    root.traverse(object => {
        if (object !== root && (names.get(object) ?? object.name) === target.name) matches.push(object);
    });
    if (!matches.length) throw new Error(`找不到名为「${target.name}」的构件。`);
    if (matches.length > 1) throw new Error(`找到 ${matches.length} 个名为「${target.name}」的构件。请在查看器中选中要测量的构件。`);
    return { partName: target.name, ...modelStats(matches[0], names) };
}

export function modelStats(root: Object3D, names?: ReadonlyMap<Object3D, string>) {
    root.updateWorldMatrix(true, false);
    const bounds = new Box3().setFromObject(root);
    const dimensions = bounds.getSize(new Vector3()).toArray();
    if (bounds.isEmpty() || !dimensions.every(Number.isFinite) || !dimensions.some(value => value > 0)) {
        throw new Error("模型没有有效的几何尺寸。");
    }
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
        unit: "m", dimensions, bounds: { min: bounds.min.toArray(), max: bounds.max.toArray() },
        meshes, triangles, lineSegments, parts: [...parts],
    };
}
