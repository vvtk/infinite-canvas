import { z } from "zod";
import { materialIds } from "./material-library";

const number = z.number().finite();
const positive = number.positive();
const point = z.tuple([number, number]);
const vector = z.tuple([number, number, number]);
const id = z.string().trim().min(1);
const part = {
    id,
    name: id,
    position: vector.optional().describe("部件原点 [x,y,z]，单位毫米，Y 朝上"),
    rotation: vector.optional().describe("XYZ 欧拉角，单位度"),
    color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
    opacity: number.min(0).max(1).optional().describe("材质不透明度。0 完全透明，1 不透明（默认）。窗玻璃、玻璃栏板等透视部件使用介于 0 和 1 的值。"),
    texture: z.object({
        id: z.enum(materialIds).describe("内置贴图 ID，取自 sketchup_search_materials 的结果"),
        tileMm: z.tuple([positive, positive]).optional().describe("贴图重复一遍的物理尺寸 [宽,高]，单位毫米，默认使用素材尺寸"),
        rotationDeg: number.optional().describe("贴图在部件局部表面顺时针旋转的角度，单位度"),
    }).strict().optional(),
    repeat: z.object({ count: z.number().int().safe().positive(), offset: vector }).strict().optional().describe("总份数（含原件），每份世界坐标位移，单位毫米"),
};
export const generateSchema = z.object({
    name: id,
    baseArtifactId: id.optional(),
    parts: z.array(z.discriminatedUnion("shape", [
        z.object({ ...part, shape: z.literal("box"), size: z.tuple([positive, positive, positive]) }).strict(),
        z.object({ ...part, shape: z.literal("cylinder"), radius: positive, height: positive }).strict(),
        z.object({ ...part, shape: z.literal("sphere"), radius: positive }).strict(),
        z.object({ ...part, shape: z.literal("extrude"), outline: z.array(point).min(3), depth: positive }).strict(),
    ])).min(1),
    assumptions: z.array(id).describe("列出推断的尺寸、比例、颜色或材质替代；没有推断时提交空数组"),
}).strict();
export type ModelRecipe = z.infer<typeof generateSchema>;
export const convertDxfSchema = z.object({
    attachmentId: id,
    name: id.optional(),
    millimetersPerUnit: positive.optional().describe("仅用于原文件未标注单位时，且用户已明确每图纸单位对应的毫米数"),
}).strict();
