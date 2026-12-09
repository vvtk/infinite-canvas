import type { TextAgentTool, TextAgentToolResult } from "@infinite-canvas/plugin-sdk";
import { z } from "zod";
import { isModelFile } from "../viewer/model-format";
import type { generateAgentGlb, readModel } from "../viewer/parse-model";
import { disposeModel, loadLocalGlb } from "../viewer/local-model";
import type { AgentModelResult } from "../viewer/parse-worker";
import { editGlbOpacity, inspectGlbMaterials } from "./glb-materials";
import { resolveAttachment } from "./attachments";
import type { AgentAttachment } from "./history";
import { convertDxfSchema, generateSchema, type ModelRecipe } from "./model-recipe";
import { materials, searchMaterials } from "./material-library";
import { modelStats } from "./model-stats";
import { analysisSchema, pauseSchema, planSchema, stepIdSchema, type SketchupTask } from "./task";
import type { ViewerBridge } from "./viewer-bridge";

export function sketchupTool<S extends z.ZodTypeAny>(description: string, inputSchema: S, execute: (value: z.infer<S>, signal: AbortSignal) => Promise<TextAgentToolResult>): TextAgentTool {
    return { description, inputSchema, execute };
}

export async function importArtifact(task: SketchupTask, bridge: ViewerBridge | null, artifactId: string, stepId: string, signal: AbortSignal) {
    return task.step(stepId, "import_model", signal, async () => {
        const artifact = task.artifact(artifactId);
        if (!bridge) return { ok: false, error: "查看器尚未准备好。" };
        const view = await bridge.importModel(artifact.file, signal, artifact.planar ? "top" : undefined);
        if (!view.model || !view.view) return { ok: false, error: "查看器未确认 GLB 加载完成。" };
        return { ok: true, result: { ...view, artifactId, loaded: true } };
    }, "查看器已加载 GLB", artifactId);
}

const materialSource = z.discriminatedUnion("type", [
    z.object({ type: z.literal("current") }).strict(),
    z.object({ type: z.literal("attachment"), attachmentId: stepIdSchema }).strict(),
]);

type Environment = {
    active: AbortSignal;
    task: SketchupTask;
    attachments: AgentAttachment[];
    bridge: () => ViewerBridge | null;
    generate: typeof generateAgentGlb;
    readModel: typeof readModel;
    readAttachment: (attachment: AgentAttachment, signal: AbortSignal) => Promise<Blob>;
};

export function createTaskTools({ active, task, attachments, bridge, readAttachment, generate, readModel }: Environment) {
    const combined = (caller: AbortSignal) => AbortSignal.any([active, caller]);
    const attachment = (id: string) => resolveAttachment(id, attachments);
    function storeGlb(bytes: ArrayBuffer, name: string, details: { planar?: boolean; recipe?: ModelRecipe } = {}) {
        const safeName = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\.glb$/i, "").trim() || "模型";
        const file = new File([bytes], `${safeName}.glb`, { type: "model/gltf-binary" });
        const artifactId = task.store({ file, ...details });
        return { artifactId, name: file.name };
    }
    async function readMaterialSource(source: z.infer<typeof materialSource>, signal: AbortSignal) {
        if (source.type === "current") {
            const viewer = bridge();
            if (!viewer) throw new Error("查看器尚未准备好。");
            return viewer.readCurrentGlb(signal);
        }
        const reference = attachment(source.attachmentId);
        if (!isModelFile(reference.name)) throw new Error("请选择 .skp 或 .glb 模型附件。");
        const bytes = await readModel(await readAttachment(reference, signal), reference.name, signal);
        return { name: reference.name, bytes };
    }
    function saveArtifact(output: AgentModelResult, name: string, recipe?: ModelRecipe): TextAgentToolResult {
        const artifact = storeGlb(output.bytes, name, { planar: output.planar, recipe });
        const textures = recipe?.parts.flatMap(({ id: partId, name: partName, texture }) => texture ? [{
            partId, partName, id: texture.id, name: materials[texture.id].name,
            tileMm: texture.tileMm ?? materials[texture.id].tileMm, rotationDeg: texture.rotationDeg ?? 0,
        }] : []);
        return { ok: true, result: { ...artifact, ...output.stats, assumptions: output.assumptions,
            ...(output.planar !== undefined ? { planar: output.planar } : {}), ...(output.skipped ? { skipped: output.skipped } : {}),
            ...(output.encoding ? { encoding: output.encoding } : {}), ...(textures?.length ? { textures } : {}), ...(recipe ? { partIds: recipe.parts.map(part => part.id) } : {}),
        } };
    }
    const stepId = stepIdSchema;
    return {
        sketchup_plan: sketchupTool("登记或修订自主任务计划。每一步声明具体操作和可检验的产出，已完成步骤必须逐字保留。", planSchema, async (input, caller) => {
            combined(caller).throwIfAborted();
            return task.plan(input);
        }),
        sketchup_complete_analysis: sketchupTool("完成计划中 analysis 类型的推导或核对步骤，提交具体尺寸、依据或核对结果。实际读文件、建模和导入由对应工具确认。", analysisSchema, async ({ stepId, evidence }, caller) => {
            return task.step(stepId, "analysis", combined(caller), async () => ({ ok: true, result: { evidence } }), evidence);
        }),
        sketchup_pause: sketchupTool("缺少影响结果的关键尺寸或依据时暂停当前任务，说明用户需要补充的内容。", pauseSchema, async ({ reason }, caller) => {
            combined(caller).throwIfAborted();
            return task.pause(reason);
        }),
        sketchup_inspect_model: sketchupTool("读取参考 SKP／GLB 场景的米制 XYZ 包围盒尺寸、部件名称、实例和几何统计。", z.object({ attachmentId: stepId, stepId: stepId.optional() }).strict(), async (input, caller) => {
            const signal = combined(caller);
            return task.step(input.stepId, "inspect_model", signal, async () => {
                const reference = attachment(input.attachmentId);
                if (!isModelFile(reference.name)) return { ok: false, error: "请选择 .skp 或 .glb 模型附件。" };
                const bytes = await readModel(await readAttachment(reference, signal), reference.name, signal);
                const { scene } = await loadLocalGlb(bytes);
                try {
                    signal.throwIfAborted();
                    return { ok: true, result: { name: reference.name, ...modelStats(scene) } };
                } finally { disposeModel(scene); }
            }, "已读取参考模型的尺寸和几何统计");
        }),
        sketchup_inspect_materials: sketchupTool("读取当前查看器模型或指定 SKP／GLB 附件的材质 ID、名称、不透明度、透明模式及引用它的网格和节点。修改已有模型的玻璃前先调用此工具。", z.object({ source: materialSource, stepId: stepId.optional() }).strict(), async (input, caller) => {
            const signal = combined(caller);
            return task.step(input.stepId, "inspect_materials", signal, async () => {
                const { name, bytes } = await readMaterialSource(input.source, signal);
                signal.throwIfAborted();
                return { ok: true, result: { name, materials: inspectGlbMaterials(bytes) } };
            }, "已读取模型材质");
        }),
        sketchup_edit_materials: sketchupTool("使用查到的材质 ID 修改已有模型的标准 glTF 不透明度，输出新的 GLB 产物。共享材质会影响所有引用它的部件。完成后用 sketchup_import_model 导入产物。", z.object({
            source: materialSource,
            stepId,
            changes: z.array(z.object({ id: z.number().int().nonnegative(), opacity: z.number().finite().min(0).max(1) }).strict()).min(1),
        }).strict(), async (input, caller) => {
            const signal = combined(caller);
            return task.step(input.stepId, "edit_materials", signal, async () => {
                const { name, bytes } = await readMaterialSource(input.source, signal);
                signal.throwIfAborted();
                const result = editGlbOpacity(bytes, input.changes);
                const ids = new Set(input.changes.map(change => change.id));
                const materials = inspectGlbMaterials(result).filter(material => ids.has(material.id));
                return { ok: true, result: { ...storeGlb(result, `${name.replace(/\.(skp|glb)$/i, "")} · 材质修订`), materials } };
            }, "已生成材质修订 GLB");
        }),
        sketchup_search_materials: sketchupTool("按中文或英文关键词查找离线内置材质。用空格分隔关键词，例如‘深色 木纹’；省略关键词列出全部。返回贴图 ID 和默认铺贴尺寸。", z.object({ query: z.string().optional(), stepId: stepId.optional() }).strict(), async (input, caller) => {
            const matches = searchMaterials(input.query);
            return task.step(input.stepId, "search_materials", combined(caller), async () => matches.length
                ? { ok: true, result: { textures: matches } }
                : { ok: false, error: "内置材质库未找到匹配。请改用更宽泛的关键词，或省略关键词查看全部。" }, "已找到匹配的内置材质");
        }),
        sketchup_generate_glb: sketchupTool("从结构化参数生成独立 GLB。尺寸和位置使用毫米，Y 轴向上，盒体、圆柱和球体以自身中心为原点，轮廓在局部 XY 平面沿 +Z 拉伸。可用 texture 为各部件应用已查到的内置贴图，用 opacity 设置玻璃透明度。引用参数化产物时同 ID 替换、不同 ID 添加。", generateSchema.extend({ stepId }), async ({ stepId, ...input }, caller) => {
            const signal = combined(caller);
            return task.step(stepId, "generate_glb", signal, async () => {
                const base = input.baseArtifactId ? task.artifact(input.baseArtifactId).recipe : undefined;
                if (input.baseArtifactId && !base) return { ok: false, error: "请引用参数化建模步骤生成的产物。" };
                const recipe = base ? {
                    ...input,
                    parts: [...base.parts.filter(part => !input.parts.some(newPart => part.id === newPart.id)), ...input.parts],
                    assumptions: [...new Set([...base.assumptions, ...input.assumptions])],
                } : input;
                const output = await generate({ format: "agent-model", recipe }, signal);
                signal.throwIfAborted();
                return saveArtifact(output, recipe.name, recipe);
            }, "已生成参数化 GLB");
        }),
        sketchup_convert_dxf_to_glb: sketchupTool("将 DXF 的受支持模型空间几何转换为 GLB，保留空间坐标和嵌套图块，输出跳过的记录和单位假设。", convertDxfSchema.extend({ stepId }), async (input, caller) => {
            const signal = combined(caller);
            return task.step(input.stepId, "convert_dxf_to_glb", signal, async () => {
                const reference = attachment(input.attachmentId);
                if (!reference.name.toLowerCase().endsWith(".dxf")) return { ok: false, error: "请选择 .dxf 附件。" };
                const file = await readAttachment(reference, signal);
                const output = await generate({ format: "agent-dxf", file, millimetersPerUnit: input.millimetersPerUnit }, signal);
                signal.throwIfAborted();
                return saveArtifact(output, input.name ?? reference.name.replace(/\.dxf$/i, ""));
            }, "已转换 DXF 并生成 GLB");
        }),
        sketchup_import_model: sketchupTool("打开 SKP／GLB 附件，或使用 artifactId 与 stepId 把任务生成的 GLB 导入当前查看器。", z.object({ attachmentId: stepId.optional(), artifactId: stepId.optional(), stepId: stepId.optional() }).strict(), async (input, caller) => {
            const signal = combined(caller);
            if (input.artifactId && input.stepId && !input.attachmentId) return importArtifact(task, bridge(), input.artifactId, input.stepId, signal);
            if (!input.attachmentId || input.artifactId || input.stepId) return { ok: false, error: "请选择附件 ID，或同时提供生成产物 ID 和导入步骤 ID。" };
            return task.step(undefined, "import_model", signal, async () => {
                const reference = attachment(input.attachmentId!);
                if (!isModelFile(reference.name)) return { ok: false, error: "请选择 .skp 或 .glb 模型附件。" };
                const file = await readAttachment(reference, signal);
                const view = await bridge()?.importModel(new File([file], reference.name, { type: reference.mimeType }), signal);
                return view ? { ok: true, result: view } : { ok: false, error: "查看器尚未准备好。" };
            });
        }),
    };
}
