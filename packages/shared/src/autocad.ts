import { z } from "zod";

export type CadOrigin = { canvasId: string; nodeId: string };
export type CadDrawing = { id: string; name: string; origin?: CadOrigin };
export type CadState = { name?: string; connected?: boolean; status?: string; saved?: boolean };
export const cadOrigin = z.object({ canvasId: z.string().min(1), nodeId: z.string().min(1) }).strict();
const number = z.number().finite();
const point = z.array(number).length(2);
const label = z.string().min(1).regex(/^[^\x00-\x1f\x7f]+$/);
const layer = label.regex(/^[^<>/\\":;?*|=,`]+$/);
const handles = z.array(z.string().regex(/^[0-9a-f]+$/i)).nonempty();
const color = z.number().int().min(1).max(255);
const style = { layer: layer.optional(), color: color.optional() };

/** 结构化工具不接受命令、路径或未声明的参数。坐标统一为图纸单位。 */
export const cadInputs = {
    inspect: z.object({ kind: z.enum(["drawing", "layers", "entities"]), layer: layer.optional(), handles: handles.optional() }).strict(),
    draw: z.object({ entities: z.array(z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("line"), start: point, end: point, ...style }).strict(),
        z.object({ kind: z.literal("rectangle"), start: point, end: point, ...style }).strict(),
        z.object({ kind: z.literal("polyline"), points: z.array(point).min(2), closed: z.boolean(), ...style }).strict(),
        z.object({ kind: z.literal("circle"), center: point, radius: number.positive(), ...style }).strict(),
        z.object({ kind: z.literal("text"), position: point, text: label, height: number.positive(), ...style }).strict(),
        z.object({ kind: z.literal("dimension"), start: point, end: point, position: point, ...style }).strict(),
    ])).nonempty() }).strict(),
    edit: z.object({ change: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("move"), handles, offset: point }).strict(),
        z.object({ kind: z.literal("copy"), handles, offset: point }).strict(),
        z.object({ kind: z.literal("rotate"), handles, center: point, degrees: number }).strict(),
        z.object({ kind: z.literal("scale"), handles, center: point, factor: number.positive() }).strict(),
        z.object({ kind: z.literal("properties"), handles, ...style }).strict(),
        z.object({ kind: z.literal("delete"), handles }).strict(),
    ]) }).strict(),
    layer: z.object({ name: layer, visible: z.boolean().optional(), color: color.optional() }).strict(),
    zoom: z.object({ window: z.array(point).length(2).optional() }).strict(),
    native: z.object({ kind: z.enum(["command", "lisp"]), code: z.string().min(1).regex(/^[^\x00]+$/) }).strict(),
    save: z.object({}).strict(),
};
export type CadOperation = keyof typeof cadInputs;
export type CadAction = { [K in CadOperation]: { op: K; input: z.infer<(typeof cadInputs)[K]> } }[CadOperation];
export function cadApproval(action: CadAction) {
    if (action.op === "native") return { title: action.input.kind === "lisp" ? "执行 AutoLISP" : "执行 AutoCAD 原生命令", detail: action.input.code };
    if (action.op === "edit" && action.input.change.kind === "delete") return { title: "删除图元", detail: action.input.change.handles.join(", ") };
}
