import { Box3, EdgesGeometry, Euler, InstancedMesh, Line, LineLoop, LineSegments, Line3, Material, Matrix4, Mesh, Object3D, Plane, Points, Texture, Triangle, Vector3 } from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";

export class ExternalModelResourceError extends Error {
    constructor() {
        super("此 GLB 依赖外部资源，请从 SketchUp 导出包含贴图的单个 GLB 文件");
    }
}

export function loadLocalGlb(glb: ArrayBuffer) {
    const loader = new GLTFLoader().register(({ json }) => ({
        name: "InfiniteCanvasLocalModel",
        beforeRoot: async () => {
            const resources: { uri?: string }[] = [...(json.buffers ?? []), ...(json.images ?? [])];
            if (resources.some(({ uri }) => uri !== undefined && !uri.startsWith("data:"))) {
                throw new ExternalModelResourceError();
            }
        },
    }));
    return loader.parseAsync(glb, "");
}

export function disposeModel(root: Object3D) {
    const geometry = new Set<Mesh["geometry"]>();
    const materials = new Set<Material>();
    const textures = new Set<Texture>();
    const images = new Set<ImageBitmap>();
    root.traverse(object => {
        if (!(object instanceof Mesh || object instanceof Line || object instanceof Points)) return;
        geometry.add(object.geometry);
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
    });
    for (const material of materials) {
        for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value);
        material.dispose();
    }
    for (const texture of textures) {
        if (typeof ImageBitmap !== "undefined" && texture.source.data instanceof ImageBitmap) images.add(texture.source.data);
        texture.dispose();
    }
    for (const image of images) image.close();
    for (const item of geometry) item.dispose();
}

export function glbPartNames({ parser }: GLTF) {
    const names = new Map<Object3D, string>();
    for (const [object, association] of parser.associations) {
        if (object instanceof Object3D && association.nodes !== undefined) {
            const name = parser.json.nodes[association.nodes]?.name;
            if (typeof name === "string" && name) names.set(object, name);
        }
    }
    return names;
}

export function readModelBounds(root: Object3D) {
    root.updateWorldMatrix(true, false);
    const bounds = new Box3().setFromObject(root);
    const dimensions = bounds.getSize(new Vector3()).toArray();
    if (bounds.isEmpty() || !dimensions.every(Number.isFinite) || !dimensions.some(value => value > 0)) {
        return null;
    }
    return { dimensions, bounds: { min: bounds.min.toArray(), max: bounds.max.toArray() } };
}

export function modelStats(root: Object3D, names?: ReadonlyMap<Object3D, string>) {
    const measurement = readModelBounds(root);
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

export type ModelProjectionView = "front" | "back" | "left" | "right" | "top" | { azimuthDeg: number; elevationDeg: number };
export type ModelProjectionBounds = { min: [number, number, number]; max: [number, number, number] };

type ProjectedPoint = [number, number];
type ProjectedSegment = [ProjectedPoint, ProjectedPoint];

function clipSegment(start: Vector3, end: Vector3, delta: Vector3, bounds: ModelProjectionBounds) {
    delta.subVectors(end, start);
    let enter = 0, exit = 1;
    for (let axis = 0; axis < 3; axis++) {
        const origin = start.getComponent(axis);
        const direction = delta.getComponent(axis);
        const min = bounds.min[axis], max = bounds.max[axis];
        if (direction === 0) {
            if (origin < min || origin > max) return false;
            continue;
        }
        const a = (min - origin) / direction, b = (max - origin) / direction;
        enter = Math.max(enter, Math.min(a, b));
        exit = Math.min(exit, Math.max(a, b));
        if (enter > exit) return false;
    }
    if (exit < 1) end.copy(start).addScaledVector(delta, exit);
    if (enter > 0) start.addScaledVector(delta, enter);
    return true;
}

type EdgeVisitor = (start: Vector3, end: Vector3) => void;

async function forEachWorldEdge(
    root: Object3D, signal: AbortSignal, visit: EdgeVisitor,
    include?: (object: Object3D) => boolean,
    includeInstance?: (object: InstancedMesh, index: number) => boolean,
) {
    signal.throwIfAborted();
    root.updateWorldMatrix(true, true);
    const objects: (Mesh | Line)[] = [];
    root.traverseVisible(object => {
        if ((object instanceof Mesh || object instanceof Line) && (!include || include(object))) objects.push(object);
    });
    const instance = new Matrix4();
    const world = new Matrix4();
    const start = new Vector3(), end = new Vector3();
    let lastYield = performance.now();
    for (const object of objects) {
        const edges = object instanceof Mesh ? new EdgesGeometry(object.geometry) : undefined;
        try {
            const geometry = edges ?? object.geometry;
            const positions = geometry.getAttribute("position");
            if (!positions) continue;
            const { index } = geometry;
            const count = index?.count ?? positions.count;
            const pairs = !!edges || object instanceof LineSegments;
            const endpoint = (point: Vector3, i: number) => point.fromBufferAttribute(positions, index?.getX(i) ?? i).applyMatrix4(world);
            const visitSegment = (a: number, b: number) => {
                endpoint(start, a);
                endpoint(end, b);
                visit(start, end);
            };
            for (let i = 0; i < (object instanceof InstancedMesh ? object.count : 1); i++) {
                if (object instanceof InstancedMesh && includeInstance && !includeInstance(object, i)) continue;
                world.copy(object.matrixWorld);
                if (object instanceof InstancedMesh) {
                    object.getMatrixAt(i, instance);
                    world.multiply(instance);
                }
                for (let j = 0; j + 1 < count; j += pairs ? 2 : 1) {
                    if (performance.now() - lastYield >= 16) {
                        await new Promise<void>(resolve => setTimeout(resolve, 0));
                        signal.throwIfAborted();
                        lastYield = performance.now();
                    }
                    visitSegment(j, j + 1);
                }
                if (object instanceof LineLoop && count > 1) visitSegment(count - 1, 0);
            }
        } finally {
            edges?.dispose();
        }
    }
    signal.throwIfAborted();
}

export type ModelEdgeSet = {
    chunks: readonly Float64Array[];
    boundsM: ModelProjectionBounds;
    lineSegments: number;
};

function collectEdges() {
    // Chunked storage keeps double-precision world coordinates without retaining scene objects or copying earlier edges.
    const chunks: Float64Array[] = [];
    const bounds = new Box3();
    let chunk = new Float64Array(0), offset = 0, lineSegments = 0;
    return {
        visit(start: Vector3, end: Vector3) {
            if (offset === chunk.length) {
                chunk = new Float64Array(1024 * 6);
                chunks.push(chunk);
                offset = 0;
            }
            start.toArray(chunk, offset);
            end.toArray(chunk, offset + 3);
            offset += 6;
            lineSegments++;
            bounds.expandByPoint(start).expandByPoint(end);
        },
        finish(emptyMessage: string): ModelEdgeSet {
            if (!lineSegments) throw new Error(emptyMessage);
            if (![...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite)) {
                throw new Error("模型包含无效的顶点坐标。");
            }
            chunks[chunks.length - 1] = chunk.subarray(0, offset);
            return { chunks, lineSegments, boundsM: { min: [bounds.min.x, bounds.min.y, bounds.min.z], max: [bounds.max.x, bounds.max.y, bounds.max.z] } };
        },
    };
}

async function forEachExtractedEdge(edges: ModelEdgeSet, signal: AbortSignal, visit: EdgeVisitor) {
    signal.throwIfAborted();
    const start = new Vector3(), end = new Vector3();
    let lastYield = performance.now();
    for (const chunk of edges.chunks) {
        for (let offset = 0; offset < chunk.length; offset += 6) {
            if (performance.now() - lastYield >= 16) {
                await new Promise<void>(resolve => setTimeout(resolve, 0));
                signal.throwIfAborted();
                lastYield = performance.now();
            }
            visit(start.fromArray(chunk, offset), end.fromArray(chunk, offset + 3));
        }
    }
    signal.throwIfAborted();
}

function clipEdges(bounds: ModelProjectionBounds, visit: EdgeVisitor): EdgeVisitor {
    if (bounds.min.some((min, axis) => !Number.isFinite(min) || !Number.isFinite(bounds.max[axis]) || min > bounds.max[axis])) {
        throw new Error("空间范围无效。boundsM 的 min 和 max 必须是米制 [X, Y, Z] 坐标，且各轴 min 不得大于 max。");
    }
    const delta = new Vector3();
    return (start, end) => {
        if (clipSegment(start, end, delta, bounds)) visit(start, end);
    };
}

export async function extractModelEdges(root: Object3D, signal: AbortSignal, include?: (object: Object3D) => boolean) {
    const collected = collectEdges();
    await forEachWorldEdge(root, signal, collected.visit, include);
    return collected.finish("模型或选定部件没有可提取的边线。");
}

export async function clipModelEdges(edges: ModelEdgeSet, boundsM: ModelProjectionBounds, signal: AbortSignal) {
    signal.throwIfAborted();
    const collected = collectEdges();
    await forEachExtractedEdge(edges, signal, clipEdges(boundsM, (start, end) => {
        if (!start.equals(end)) collected.visit(start, end);
    }));
    return collected.finish("指定空间范围内没有可用的边线，请检查米制坐标。");
}

function edgeProjector(view: ModelProjectionView) {
    const segments = new Map<string, ProjectedSegment>();
    const millimeters = (metres: number) => Math.round(metres * 1e6) / 1e3;
    let axes: { right: Vector3; up: Vector3 } | undefined;
    if (typeof view !== "string") {
        const degreesToRadians = Math.PI / 180;
        const rotation = new Euler(-view.elevationDeg * degreesToRadians, (view.azimuthDeg % 360) * degreesToRadians, 0, "YXZ");
        axes = { right: new Vector3(1, 0, 0).applyEuler(rotation), up: new Vector3(0, 1, 0).applyEuler(rotation) };
    }
    const project = (position: Vector3): ProjectedPoint => {
        if (axes) return [millimeters(position.dot(axes.right)), millimeters(position.dot(axes.up))];
        const { x, y, z } = position;
        if (view === "top") return [millimeters(x), millimeters(-z)];
        const horizontal = view === "front" || view === "back" ? x : z;
        return [millimeters(view === "back" || view === "right" ? -horizontal : horizontal), millimeters(y)];
    };
    const add = (a: ProjectedPoint, b: ProjectedPoint) => {
        if (!a.every(Number.isFinite) || !b.every(Number.isFinite)) throw new Error("模型包含无效的顶点坐标。");
        const start = a.join(","), end = b.join(",");
        if (start === end) return;
        const key = start < end ? `${start}/${end}` : `${end}/${start}`;
        segments.set(key, [a, b]);
    };
    return {
        visit(start: Vector3, end: Vector3) {
            add(project(start), project(end));
        },
        finish(boundsM?: ModelProjectionBounds) {
            if (!segments.size) throw new Error(boundsM
                ? "指定空间范围在该视角下没有可投影的线段，请检查米制坐标或选择其他方向。"
                : "该方向没有可投影的线段，请检查模型或选择其他方向。");
            return [...segments.values()];
        },
    };
}

export async function projectExtractedEdges(edges: ModelEdgeSet, view: ModelProjectionView, signal: AbortSignal) {
    const projector = edgeProjector(view);
    await forEachExtractedEdge(edges, signal, projector.visit);
    return projector.finish();
}

export async function projectModelEdges(
    root: Object3D, view: ModelProjectionView, signal: AbortSignal,
    include?: (object: Object3D) => boolean, boundsM?: ModelProjectionBounds,
    includeInstance?: (object: InstancedMesh, index: number) => boolean,
) {
    signal.throwIfAborted();
    const projector = edgeProjector(view);
    const visit = boundsM ? clipEdges(boundsM, projector.visit) : projector.visit;
    await forEachWorldEdge(root, signal, visit, include, includeInstance);
    return projector.finish(boundsM);
}

async function forEachWorldTriangle(
    root: Object3D, signal: AbortSignal, visit: (points: Vector3[], mesh: Mesh, instance: number) => void,
    include?: (mesh: Mesh) => boolean,
) {
    signal.throwIfAborted();
    root.updateWorldMatrix(true, true);
    const meshes: Mesh[] = [];
    root.traverseVisible(object => { if (object instanceof Mesh && (!include || include(object))) meshes.push(object); });
    const world = new Matrix4();
    const instance = new Matrix4();
    const points = [new Vector3(), new Vector3(), new Vector3()];
    let lastYield = performance.now();
    for (const mesh of meshes) {
        const { index } = mesh.geometry;
        const positions = mesh.geometry.getAttribute("position");
        if (!positions) continue;
        for (let i = 0; i < (mesh instanceof InstancedMesh ? mesh.count : 1); i++) {
            world.copy(mesh.matrixWorld);
            if (mesh instanceof InstancedMesh) {
                mesh.getMatrixAt(i, instance);
                world.multiply(instance);
            }
            const reflected = world.determinant() < 0;
            const end = index?.count ?? positions.count;
            for (let first = 0; first + 2 < end; first += 3) {
                if (performance.now() - lastYield >= 16) {
                    await new Promise<void>(resolve => setTimeout(resolve, 0));
                    signal.throwIfAborted();
                    lastYield = performance.now();
                }
                for (let j = 0; j < 3; j++) {
                    const offset = first + (reflected && j > 0 ? 3 - j : j);
                    points[j].fromBufferAttribute(positions, index?.getX(offset) ?? offset).applyMatrix4(world);
                }
                if (!points.every(p => [p.x, p.y, p.z].every(Number.isFinite))) throw new Error("模型包含无效的顶点坐标。");
                visit(points, mesh, i);
            }
        }
    }
    signal.throwIfAborted();
}

function upwardHorizontalArea([a, b, c]: Vector3[], heightMm: number) {
    if (Math.round(b.y * 1000) !== heightMm || Math.round(c.y * 1000) !== heightMm) return 0;
    return ((b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z)) / 2;
}

export async function modelHorizontalSurfaces(
    root: Object3D, minimumAreaM2: number, signal: AbortSignal, include?: (mesh: Mesh) => boolean,
) {
    const byHeight = new Map<number, number>();
    await forEachWorldTriangle(root, signal, points => {
        const height = Math.round(points[0].y * 1000);
        const area = upwardHorizontalArea(points, height);
        if (area > 0) byHeight.set(height, (byHeight.get(height) ?? 0) + area);
    }, include);
    return [...byHeight].filter(([, area]) => area >= minimumAreaM2).sort(([a], [b]) => a - b)
        .map(([height, area]) => ({ elevationM: height / 1000, upwardFaceAreaM2: Math.round(area * 1000) / 1000 }));
}

export async function sectionModelAtHeights(
    root: Object3D, heightsM: readonly number[], signal: AbortSignal, include?: (mesh: Mesh) => boolean,
) {
    const axis = new Vector3(0, 1, 0);
    const cuts = heightsM.map(height => ({ plane: new Plane(axis, -height), segments: new Map<string, ProjectedSegment>() }));
    const line = new Line3();
    const hit = new Vector3();
    const toDrawing = (p: Vector3): ProjectedPoint => [Math.round(p.x * 1e6) / 1e3, Math.round(-p.z * 1e6) / 1e3];
    await forEachWorldTriangle(root, signal, points => {
        const low = Math.min(...points.map(p => p.y));
        const high = Math.max(...points.map(p => p.y));
        for (const { plane, segments } of cuts) {
            const height = -plane.constant;
            if (height < low || height > high || low === high) continue;
            const endpoints = new Map<string, ProjectedPoint>();
            for (let i = 0; i < 3; i++) {
                const a = points[i], b = points[(i + 1) % 3];
                const result = a.y === height ? a : plane.intersectLine(line.set(a, b), hit);
                if (result) {
                    const point = toDrawing(result);
                    endpoints.set(point.join(","), point);
                }
            }
            if (endpoints.size !== 2) continue;
            const [a, b] = [...endpoints.keys()].sort();
            segments.set(`${a}/${b}`, [endpoints.get(a)!, endpoints.get(b)!]);
        }
    }, include);
    return cuts.map(({ segments }) => [...segments.values()]);
}

export async function sectionModelWithFurniture(
    root: Object3D, cuts: readonly { elevationM: number; floorElevationM: number }[], floorElevationsM: readonly number[],
    furnitureRoots: ReadonlyMap<Object3D, string>, signal: AbortSignal,
) {
    type Item = { name: string; bounds: Box3; floor?: number };
    const meshes = new Map<Mesh, Item[]>();
    const grouped = new Map<Object3D, Item>();
    const items: Item[] = [];
    const item = (name: string) => {
        const result = { name, bounds: new Box3() };
        items.push(result);
        return result;
    };
    root.traverseVisible(object => {
        if (!(object instanceof Mesh) || !object.geometry.getAttribute("position")?.count) return;
        let owner: Object3D | null = object;
        while (owner && !furnitureRoots.has(owner)) owner = owner.parent;
        if (!owner) return;
        const name = furnitureRoots.get(owner)!;
        if (object instanceof InstancedMesh) {
            meshes.set(object, Array.from({ length: object.count }, () => item(name)));
        } else {
            let group = grouped.get(owner);
            if (!group) grouped.set(owner, group = item(name));
            meshes.set(object, [group]);
        }
    });
    await forEachWorldTriangle(root, signal, (points, mesh, instance) => {
        const bounds = meshes.get(mesh)![instance].bounds;
        for (const point of points) bounds.expandByPoint(point);
    }, mesh => meshes.has(mesh));

    // shortcut: use the furniture's world-space footprint bounds for slab overlap until exact contact geometry is needed.
    const floors = new Map([...floorElevationsM].sort((a, b) => a - b).map(value => [Math.round(value * 1000), [] as Item[]]));
    const levels = [...floors.keys()].reverse();
    for (const entry of items) {
        if (entry.bounds.isEmpty()) continue;
        const base = Math.round(entry.bounds.min.y * 1000);
        const floor = levels.find(height => height <= base);
        if (floor !== undefined) floors.get(floor)!.push(entry);
    }
    const footprint = new Box3();
    const support = new Triangle();
    await forEachWorldTriangle(root, signal, (points) => {
        const height = Math.round(points[0].y * 1000);
        const candidates = floors.get(height);
        if (!candidates?.length || upwardHorizontalArea(points, height) <= 0) return;
        support.set(points[0], points[1], points[2]);
        support.a.y = support.b.y = support.c.y = 0;
        for (let index = candidates.length - 1; index >= 0; index--) {
            const entry = candidates[index];
            footprint.copy(entry.bounds);
            footprint.min.y = footprint.max.y = 0;
            if (!footprint.intersectsTriangle(support)) continue;
            entry.floor = height;
            candidates.splice(index, 1);
        }
    }, mesh => !meshes.has(mesh));
    const sections = await sectionModelAtHeights(root, cuts.map(cut => cut.elevationM), signal, mesh => !meshes.has(mesh));
    const overlays = [];
    for (const { floorElevationM } of cuts) {
        const floor = Math.round(floorElevationM * 1000);
        const placed = items.filter(entry => entry.floor === floor);
        const matches = (object: Object3D) => (meshes.get(object as Mesh) ?? []).some(entry => entry.floor === floor);
        const segments = placed.length ? await projectModelEdges(root, "top", signal, matches, undefined,
            (object, index) => meshes.get(object)?.[index].floor === floor) : [];
        overlays.push({ itemCount: placed.length, segments });
    }
    return { sections, overlays, unassignedParts: [...new Set(items.filter(entry => entry.floor === undefined).map(entry => entry.name))] };
}
