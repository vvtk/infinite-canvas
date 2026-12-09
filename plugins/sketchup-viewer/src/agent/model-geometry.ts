import { BoxGeometry, CylinderGeometry, ExtrudeGeometry, Group, MathUtils, Mesh, MeshStandardMaterial, Object3D, Shape, SphereGeometry, Vector3, type BufferGeometry, type Texture } from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { disposeModel } from "../viewer/local-model";
import { materials, type MaterialId } from "./material-library";
import { generateSchema, type ModelRecipe } from "./model-recipe";
import { modelStats } from "./model-stats";

export function buildRecipe(input: unknown, textures?: ReadonlyMap<MaterialId, Texture>) {
    const recipe = generateSchema.parse(input);
    if (new Set(recipe.parts.map(part => part.id)).size !== recipe.parts.length) throw new Error("部件 ID 不能重复。");
    checkBoxFaces(recipe.parts);
    const root = new Group();
    root.name = recipe.name;
    try {
        for (const part of recipe.parts) {
            const map = part.texture && textures?.get(part.texture.id);
            if (part.texture && !map) throw new Error(`无法读取内置贴图：${part.texture.id}`);
            let geometry;
            switch (part.shape) {
                case "box": geometry = new BoxGeometry(...part.size); break;
                case "cylinder": geometry = new CylinderGeometry(part.radius, part.radius, part.height, 32); break;
                case "sphere": geometry = new SphereGeometry(part.radius, 32, 16); break;
                case "extrude": {
                    const area = part.outline.reduce((sum, [x, y], index) => {
                        const [nextX, nextY] = part.outline[(index + 1) % part.outline.length];
                        return sum + x * nextY - y * nextX;
                    }, 0);
                    if (!Number.isFinite(area) || area === 0) throw new Error(`部件 ${part.id} 的轮廓面积无效。`);
                    const shape = new Shape();
                    part.outline.forEach(([x, y], index) => index ? shape.lineTo(x, y) : shape.moveTo(x, y));
                    shape.closePath();
                    geometry = new ExtrudeGeometry(shape, { depth: part.depth, bevelEnabled: false });
                    break;
                }
            }
            const opacity = part.opacity ?? 1;
            const material = new MeshStandardMaterial({
                color: part.color ?? (map ? "#ffffff" : "#b7ada0"),
                map: map ?? null,
                roughness: part.texture ? materials[part.texture.id].roughness : 1,
                opacity,
                transparent: opacity < 1,
                depthWrite: opacity === 1,
            });
            for (let index = 0; index < (part.repeat?.count ?? 1); index++) {
                const mesh = new Mesh(geometry, material);
                mesh.name = part.repeat && part.repeat.count > 1 ? `${part.name} ${index + 1}` : part.name;
                mesh.position.fromArray(part.position ?? [0, 0, 0]);
                if (part.repeat) mesh.position.addScaledVector(new Vector3(...part.repeat.offset), index);
                if (part.rotation) mesh.rotation.set(...part.rotation.map(MathUtils.degToRad) as [number, number, number]);
                root.add(mesh);
            }
            if (part.texture) applyTextureUvs(geometry, part, part.texture);
        }
        root.scale.setScalar(0.001);
        return root;
    } catch (error) {
        disposeModel(root);
        throw error;
    }
}

type Part = ModelRecipe["parts"][number];

function checkBoxFaces(parts: Part[]) {
    type Face = { name: string; minU: number; maxU: number; minV: number; maxV: number };
    const planes = new Map<string, Face[]>();
    for (const part of parts) {
        if (part.shape !== "box" || (part.opacity ?? 1) !== 1 || part.rotation?.some(angle => angle !== 0)) continue;
        const count = part.repeat?.count ?? 1;
        for (let index = 0; index < count; index++) {
            const name = count === 1 ? part.name : `${part.name} ${index + 1}`;
            const center = part.size.map((_, axis) => (part.position?.[axis] ?? 0) + index * (part.repeat?.offset[axis] ?? 0));
            const min = part.size.map((size, axis) => center[axis] - size / 2);
            const max = part.size.map((size, axis) => center[axis] + size / 2);
            for (const axis of [0, 1, 2]) {
                const u = (axis + 1) % 3, v = (axis + 2) % 3;
                // Opposing faces can touch at a normal joint without sharing a visible surface.
                for (const [side, bounds] of [["-", min], ["+", max]] as const) {
                    const key = `${axis}:${side}:${bounds[axis]}`;
                    const face = { name, minU: min[u], maxU: max[u], minV: min[v], maxV: max[v] };
                    const group = planes.get(key);
                    if (group) group.push(face);
                    else planes.set(key, [face]);
                }
            }
        }
    }
    for (const faces of planes.values()) {
        faces.sort((a, b) => a.minU - b.minU);
        for (const [index, face] of faces.entries()) {
            for (let next = index + 1; next < faces.length && faces[next].minU < face.maxU; next++) {
                const other = faces[next];
                if (other.minV < face.maxV && other.maxV > face.minV) {
                    throw new Error(`「${face.name}」和「${other.name}」的同向外表面共面重叠，会导致闪烁。请拆分重叠墙段，或调整对应部件的厚度和位置后重新生成。`);
                }
            }
        }
    }
}

function applyTextureUvs(geometry: BufferGeometry, part: Part, texture: NonNullable<Part["texture"]>) {
    const [tileU, tileV] = texture.tileMm ?? materials[texture.id].tileMm;
    const angle = MathUtils.degToRad((texture.rotationDeg ?? 0) % 360);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const uv = geometry.getAttribute("uv");
    const position = geometry.getAttribute("position");
    const source = uv.clone();
    const writeUv = (index: number, u: number, v: number) => {
        const x = Math.fround((u * cos - v * sin) / tileU);
        const y = Math.fround((-u * sin - v * cos) / tileV);
        if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`部件 ${part.id} 的铺贴尺寸无效。`);
        uv.setXY(index, x, y);
    };
    if (part.shape === "extrude") {
        const [caps, sides] = geometry.groups;
        for (let i = caps.start; i < caps.start + caps.count; i++) writeUv(i, position.getX(i), position.getY(i));
        // Each side quad is emitted as A B D / B C D. Measure its actual edge length in XY.
        for (let i = sides.start; i < sides.start + sides.count; i += 6) {
            const length = Math.hypot(position.getX(i + 1) - position.getX(i), position.getY(i + 1) - position.getY(i));
            [0, length, 0, length, length, 0].forEach((u, offset) => writeUv(i + offset, u, position.getZ(i + offset)));
        }
        return;
    }
    if (part.shape === "sphere") {
        for (let i = 0; i < uv.count; i++) writeUv(i, source.getX(i) * 2 * Math.PI * part.radius, source.getY(i) * Math.PI * part.radius);
        return;
    }
    const index = geometry.index!;
    for (const group of geometry.groups) {
        const face = group.materialIndex!;
        const [width, height] = part.shape === "box"
            ? [[part.size[2], part.size[1]], [part.size[0], part.size[2]], [part.size[0], part.size[1]]][Math.floor(face / 2)]
            : face === 0 ? [2 * Math.PI * part.radius, part.height] : [2 * part.radius, 2 * part.radius];
        for (let i = group.start; i < group.start + group.count; i++) {
            const vertex = index.getX(i);
            writeUv(vertex, source.getX(vertex) * width, source.getY(vertex) * height);
        }
    }
}

export async function exportAgentGlb(root: Object3D) {
    try {
        const stats = modelStats(root);
        const bytes = await new GLTFExporter().parseAsync(root, { binary: true });
        if (!(bytes instanceof ArrayBuffer)) throw new Error("未能生成 GLB 文件。");
        return { bytes, stats };
    } finally {
        disposeModel(root);
    }
}
