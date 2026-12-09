import { Group, MathUtils } from "three";
import { disposeModel, loadLocalGlb } from "../viewer/local-model";
import { exportAgentGlb } from "./model-geometry";
import { modelStats } from "./model-stats";

export type MergeModel = { name: string; bytes: ArrayBuffer };
export type MergeAddition = MergeModel & { translationMm?: [number, number, number]; rotationYDeg?: number };

export async function mergeAgentGlb(base: MergeModel, additions: MergeAddition[]) {
    const root = new Group();
    const models: MergeAddition[] = [base, ...additions];
    try {
        for (const model of models) {
            try {
                const { scene } = await loadLocalGlb(model.bytes);
                const group = new Group();
                group.name = model.name;
                group.add(scene);
                root.add(group);
                modelStats(scene);
                const [x, y, z] = model.translationMm ?? [0, 0, 0];
                group.position.set(x / 1_000, y / 1_000, z / 1_000);
                group.rotation.y = MathUtils.degToRad(model.rotationYDeg ?? 0);
            } catch (error) {
                throw new Error(`无法合并「${model.name}」：${error instanceof Error ? error.message : String(error)}`);
            }
        }
    } catch (error) {
        disposeModel(root);
        throw error;
    }
    return exportAgentGlb(root);
}
