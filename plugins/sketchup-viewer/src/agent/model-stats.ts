import { Box3, InstancedMesh, Line, Mesh, Object3D, Vector3 } from "three";

export function modelStats(root: Object3D) {
    const bounds = new Box3().setFromObject(root);
    const dimensions = bounds.getSize(new Vector3()).toArray();
    if (bounds.isEmpty() || !dimensions.every(Number.isFinite) || !dimensions.some(value => value > 0)) {
        throw new Error("模型没有有效的几何尺寸。");
    }
    let meshes = 0, triangles = 0, lineSegments = 0;
    const parts = new Set<string>();
    root.traverse(object => {
        if (object !== root && object.name) parts.add(object.name);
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
