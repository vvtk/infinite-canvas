import { Color, DoubleSide, InstancedMesh, Matrix4, SRGBColorSpace, Vector2, Vector3, type Material, type Mesh, type Texture } from "three";
import type { SketchUpExport } from "./write-sketchup";

export async function prepareSketchUp(meshes: ReadonlyMap<Mesh, Material | Material[]>, doc: Document, signal: AbortSignal): Promise<SketchUpExport> {
    const parts: SketchUpExport["parts"] = [];
    const materials: SketchUpExport["materials"] = [];
    const materialIds = new Map<Material, number>();
    const textures = new Map<Texture, Blob | undefined>();
    const instance = new Matrix4();
    const transform = new Matrix4();
    const point = new Vector3();
    const coord = new Vector2();
    for (const [mesh, original] of meshes) {
        signal.throwIfAborted();
        const { geometry } = mesh;
        const count = geometry.getAttribute("position")?.count ?? 0;
        if (!count) continue;
        const index = geometry.getIndex();
        const drawCount = index?.count ?? count;
        const groups = Array.isArray(original) ? geometry.groups : [{ start: 0, count: drawCount, materialIndex: 0 }];
        const batches = [];
        for (const group of groups) {
            const start = Math.max(group.start, geometry.drawRange.start);
            const end = Math.min(group.start + group.count, geometry.drawRange.start + geometry.drawRange.count, drawCount);
            const length = Math.floor((end - start) / 3) * 3;
            const material = Array.isArray(original) ? original[group.materialIndex ?? 0] : original;
            if (length < 3 || !material) continue;
            const { color, map } = material as Material & { color?: Color; map?: Texture | null };
            let materialId = materialIds.get(material);
            if (materialId === undefined) {
                if (map && !textures.has(map)) textures.set(map, await encodeTexture(map, doc));
                signal.throwIfAborted();
                const tint = (color ?? new Color()).getRGB(new Color(), SRGBColorSpace);
                materialId = materials.length;
                materials.push({
                    name: material.name || "材质",
                    color: [tint.r, tint.g, tint.b].map(value => Math.round(Math.min(1, Math.max(0, value)) * 255)) as [number, number, number],
                    opacity: material.opacity,
                    texture: map ? textures.get(map) : undefined,
                });
                materialIds.set(material, materialId);
            }
            const indices = new Uint32Array(length);
            for (let i = 0; i < length; i++) indices[i] = index ? index.getX(start + i) : start + i;
            const uvName = map?.channel ? `uv${map.channel}` : "uv";
            const uv = map && materials[materialId].texture ? geometry.getAttribute(uvName) : undefined;
            let mapped: Float32Array<ArrayBuffer> | undefined;
            if (map && uv) {
                if (map.matrixAutoUpdate) map.updateMatrix();
                mapped = new Float32Array(count * 2);
                for (let i = 0; i < count; i++) {
                    coord.fromBufferAttribute(uv, i).applyMatrix3(map.matrix);
                    // glTF images have their origin at the top left. SketchUp UVs start at the bottom left.
                    coord.set(coord.x, map.flipY ? coord.y : 1 - coord.y).toArray(mapped, i * 2);
                }
            }
            batches.push({ indices, uv: mapped, material: materialId, doubleSided: material.side === DoubleSide });
        }
        if (!batches.length) continue;
        for (let i = 0; i < (mesh instanceof InstancedMesh ? mesh.count : 1); i++) {
            transform.copy(mesh.matrixWorld);
            if (mesh instanceof InstancedMesh) {
                mesh.getMatrixAt(i, instance);
                transform.multiply(instance);
            }
            const positions = new Float64Array(count * 3);
            for (let j = 0; j < count; j++) mesh.getVertexPosition(j, point).applyMatrix4(transform).toArray(positions, j * 3);
            const mirrored = transform.determinant() < 0;
            for (const batch of batches) parts.push({ ...batch, positions, mirrored });
        }
    }
    return { materials, parts };
}

async function encodeTexture(texture: Texture, doc: Document) {
    const image = texture.image;
    if (!(image instanceof ImageBitmap || image instanceof HTMLImageElement || image instanceof HTMLCanvasElement)) return;
    const canvas = doc.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context || !canvas.width || !canvas.height) return;
    context.drawImage(image, 0, 0);
    return await new Promise<Blob | undefined>(resolve => canvas.toBlob(blob => resolve(blob ?? undefined), "image/png"));
}
