import { Mesh, Object3D, Raycaster, Vector3 } from "three";
import type { Vector } from "../session";

export type ProbeSegment = { id: string; from: Vector; to: Vector };

export function probeGeometry(root: Object3D, names: ReadonlyMap<Object3D, string>, segments: ProbeSegment[], signal: AbortSignal) {
    signal.throwIfAborted();
    root.updateWorldMatrix(true, true);
    const meshes: Mesh[] = [];
    root.traverse(object => { if (object instanceof Mesh) meshes.push(object); });
    const raycaster = new Raycaster();
    const probeResults = segments.map(({ id, from, to }) => {
        signal.throwIfAborted();
        const origin = new Vector3(...from);
        const end = new Vector3(...to);
        const direction = end.clone().sub(origin);
        const length = Math.hypot(direction.x, direction.y, direction.z);
        if (!Number.isFinite(length) || length <= 0) throw new Error(`测量线「${id}」需要两个不同的有限坐标端点。`);
        direction.set(direction.x / length, direction.y / length, direction.z / length);
        raycaster.far = length;
        raycaster.set(origin, direction);
        const front = raycaster.intersectObjects(meshes, false)[0];
        // Looking from both ends includes both faces of single-sided meshes without changing viewer materials.
        raycaster.set(end, direction.negate());
        const back = raycaster.intersectObjects(meshes, false).at(-1);
        const backDistance = back ? origin.distanceTo(back.point) : Infinity;
        const hit = front && front.distance <= backDistance ? front : back;
        if (!hit) return { id, firstHit: null };
        let part = hit.object;
        while (part.parent && part.parent !== root && !names.has(part)) part = part.parent;
        return { id, firstHit: {
            partName: names.get(part) || part.name || hit.object.name || "未命名对象",
            point: hit.point.toArray(), distance: origin.distanceTo(hit.point),
        } };
    });
    return { unit: "m", probeResults };
}
