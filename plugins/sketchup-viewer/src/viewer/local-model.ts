import { Line, Material, Mesh, Object3D, Points, Texture } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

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
