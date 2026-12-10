import { Box3, EdgesGeometry, InstancedMesh, Line, LineLoop, LineSegments, Material, Matrix4, Mesh, Object3D, Points, Texture, Vector3 } from "three";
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

type ModelProjectionView = "front" | "back" | "left" | "right" | "top";
type ProjectedPoint = [number, number];
type ProjectedSegment = [ProjectedPoint, ProjectedPoint];

export async function projectModelEdges(root: Object3D, view: ModelProjectionView, signal: AbortSignal, include?: (object: Object3D) => boolean) {
    signal.throwIfAborted();
    root.updateWorldMatrix(true, true);
    const objects: (Mesh | Line)[] = [];
    root.traverseVisible(object => {
        if ((object instanceof Mesh || object instanceof Line) && (!include || include(object))) objects.push(object);
    });
    const segments = new Map<string, ProjectedSegment>();
    const instance = new Matrix4();
    const world = new Matrix4();
    const point = new Vector3();
    let lastYield = performance.now();
    const millimeters = (metres: number) => Math.round(metres * 1e6) / 1e3;
    const project = ({ x, y, z }: Vector3): ProjectedPoint => {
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
    for (const object of objects) {
        const edges = object instanceof Mesh ? new EdgesGeometry(object.geometry) : undefined;
        try {
            const geometry = edges ?? object.geometry;
            const positions = geometry.getAttribute("position");
            if (!positions) continue;
            const { index } = geometry;
            const count = index?.count ?? positions.count;
            const pairs = !!edges || object instanceof LineSegments;
            const endpoint = (i: number) => project(point.fromBufferAttribute(positions, index?.getX(i) ?? i).applyMatrix4(world));
            for (let i = 0; i < (object instanceof InstancedMesh ? object.count : 1); i++) {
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
                    add(endpoint(j), endpoint(j + 1));
                }
                if (object instanceof LineLoop && count > 1) add(endpoint(count - 1), endpoint(0));
            }
        } finally {
            edges?.dispose();
        }
    }
    signal.throwIfAborted();
    if (!segments.size) throw new Error("该方向没有可投影的线段，请检查模型或选择其他方向。");
    return [...segments.values()];
}
