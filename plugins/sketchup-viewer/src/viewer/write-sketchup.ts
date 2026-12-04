import { create, METRES_TO_INCHES, SkpWriteError } from "openskp";

type Point = [number, number, number];
type UV = [number, number];
export class NoSketchUpFacesError extends Error {
    constructor() { super("当前 GLB 没有可转换为 SketchUp 面的三角网格"); }
}

export type SketchUpExport = {
    materials: { name: string; color: Point; opacity: number; texture?: Blob }[];
    parts: {
        positions: Float64Array<ArrayBuffer>;
        indices: Uint32Array<ArrayBuffer>;
        material: number;
        uv?: Float32Array<ArrayBuffer>;
        doubleSided: boolean;
        mirrored: boolean;
    }[];
};

export async function writeSketchUp({ materials, parts }: SketchUpExport) {
    const builder = create();
    const handles = await Promise.all(materials.map(async ({ name, color, opacity, texture }, index) => ({
        color: builder.addMaterial(`${name} ${index + 1}`, color, opacity),
        texture: texture && builder.addTextureMaterial(`${name} ${index + 1}（贴图）`, new Uint8Array(await texture.arrayBuffer()), "base-color.png", 1, 1, opacity),
    })));
    let faces = 0;
    for (const { positions, indices, material, uv, doubleSided, mirrored } of parts) {
        const handlesForPart = handles[material];
        const point = (index: number): Point => {
            const offset = index * 3;
            // GLB is Y-up in meters. SketchUp is Z-up in inches.
            return [positions[offset] * METRES_TO_INCHES, -positions[offset + 2] * METRES_TO_INCHES, positions[offset + 1] * METRES_TO_INCHES];
        };
        for (let offset = 0; offset + 2 < indices.length; offset += 3) {
            const a = indices[offset];
            const b = indices[offset + (mirrored ? 2 : 1)];
            const c = indices[offset + (mirrored ? 1 : 2)];
            const points = [point(a), point(b), point(c)] as const;
            if (!hasArea(...points)) continue;
            const pins = handlesForPart.texture && uv ? texturePins(points, uv, [a, b, c]) : undefined;
            const handle = pins ? handlesForPart.texture : handlesForPart.color;
            try {
                builder.addFace(points, {
                    material: handle,
                    backMaterial: doubleSided ? handle : undefined,
                    frontUv: pins,
                    backUv: doubleSided ? pins : undefined,
                });
                faces++;
            } catch (error) {
                // OpenSKP validates the plane before writing. Sliver triangles can fail its plane calculation.
                if (!(error instanceof SkpWriteError) || !/^face points are (collinear|not coplanar)/.test(error.message)) throw error;
            }
        }
    }
    if (!faces) throw new NoSketchUpFacesError();
    return builder.toBytes();
}

function hasArea(a: Point, b: Point, c: Point) {
    const ab = b.map((value, axis) => value - a[axis]);
    const ac = c.map((value, axis) => value - a[axis]);
    return Math.hypot(ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]) > 0;
}

function texturePins(points: readonly Point[], uv: Float32Array, indices: number[]): [Point, UV][] | undefined {
    const coords = indices.map(index => [uv[2 * index], uv[2 * index + 1]] as UV);
    const [[ax, ay], [bx, by], [cx, cy]] = coords;
    const determinant = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    // OpenSKP requires three noncollinear UV pins. Use the base color for collapsed mappings.
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-9) return;
    return points.map((point, index) => [point, coords[index]]);
}
