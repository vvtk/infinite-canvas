import type { Object3D } from "three";
import { modelStats, readModelBounds } from "@infinite-canvas/plugin-sdk/local-model";

export type InspectionTarget = "selection" | { name: string } | { names: string[] };

type ModelInspection = ReturnType<typeof modelStats> & { partName: string | null };
type PartInspection = { unit: string; partBounds: { partName: string; measurement: ReturnType<typeof readModelBounds> }[]; missingParts: string[] };

export function inspectLoadedModel(root: Object3D, names: ReadonlyMap<Object3D, string>, target?: InspectionTarget, selection?: Object3D): ModelInspection | PartInspection {
    if (!target) return { partName: null, ...modelStats(root, names) };
    if (target === "selection") {
        if (!selection) throw new Error("当前没有选中的构件。请在查看器中选择构件，或指定构件名称。");
        return { partName: names.get(selection) || selection.name || "未命名对象", ...modelStats(selection, names) };
    }
    const matches = new Map<string, Object3D[]>(("names" in target ? target.names : [target.name]).map(name => [name, []]));
    root.traverse(object => {
        if (object !== root) matches.get(names.get(object) ?? object.name)?.push(object);
    });
    if ("names" in target) {
        const partBounds = [...matches].flatMap(([partName, objects]) => objects.map(object => ({ partName, measurement: readModelBounds(object) })));
        const missingParts = [...matches].filter(([, objects]) => !objects.length).map(([name]) => name);
        return { unit: "m", partBounds, missingParts };
    }
    const objects = matches.get(target.name)!;
    if (!objects.length) throw new Error(`找不到名为「${target.name}」的构件。`);
    if (objects.length > 1) throw new Error(`找到 ${objects.length} 个名为「${target.name}」的构件。请用 target.names 读取各自的坐标，或在查看器中选中要测量的构件。`);
    return { partName: target.name, ...modelStats(objects[0], names) };
}
