import { BoxGeometry, CylinderGeometry, ExtrudeGeometry, Group, MathUtils, Mesh, MeshStandardMaterial, Object3D, Shape, SphereGeometry, Vector3 } from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { disposeModel } from "../viewer/local-model";
import { generateSchema } from "./model-recipe";
import { modelStats } from "./model-stats";

export function buildRecipe(input: unknown) {
    const recipe = generateSchema.parse(input);
    if (new Set(recipe.parts.map(part => part.id)).size !== recipe.parts.length) throw new Error("部件 ID 不能重复。");
    const root = new Group();
    root.name = recipe.name;
    try {
        for (const part of recipe.parts) {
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
                color: part.color ?? "#b7ada0",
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
        }
        root.scale.setScalar(0.001);
        return root;
    } catch (error) {
        disposeModel(root);
        throw error;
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
