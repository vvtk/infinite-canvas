import { toolDescriptions } from "./tool-descriptions";
import { resolveAttachment, type AgentAttachment, type TextAgentTool, type TextAgentToolResult } from "@infinite-canvas/plugin-sdk";
import { z } from "zod";
import type { savedModel } from "../nodes/model-resource";
import { isModelFile } from "../viewer/model-format";
import type { generateAgentGlb, readModel } from "../viewer/parse-model";
import { disposeModel, loadLocalGlb, modelStats } from "@infinite-canvas/plugin-sdk/local-model";
import type { AgentModelResult } from "../viewer/parse-worker";
import { editGlbOpacity, inspectGlbMaterials } from "./glb-materials";
import { convertDxfSchema, generateSchema, type ModelRecipe } from "./model-recipe";
import { materials, searchMaterials } from "./material-library";
import type { MergeAddition } from "./merge-models";
import { analysisSchema, pauseSchema, planSchema, stepIdSchema, type SketchupTask } from "./task";
import type { ViewerBridge } from "./viewer-bridge";

export function sketchupTool<S extends z.ZodTypeAny>(description: string, inputSchema: S, execute: (value: z.infer<S>, signal: AbortSignal) => Promise<TextAgentToolResult>): TextAgentTool {
    return { description, inputSchema, execute };
}

export async function importArtifact(task: SketchupTask, bridge: ViewerBridge | null, artifactId: string, stepId: string, signal: AbortSignal) {
    return task.step(stepId, "import_model", signal, async () => {
        const artifact = task.artifact(artifactId);
        if (!bridge) return { ok: false, error: "查看器尚未准备好。" };
        const view = await bridge.importModel(artifact.file, signal, artifact.planar ? "top" : undefined, true);
        if (!view.model || !view.view) return { ok: false, error: "查看器未确认 GLB 加载完成。" };
        return { ok: true, result: { ...view, artifactId, loaded: true } };
    }, "查看器已加载 GLB", artifactId);
}

const materialSource = z.discriminatedUnion("type", [
    z.object({ type: z.literal("current") }).strict(),
    z.object({ type: z.literal("attachment"), attachmentId: stepIdSchema }).strict(),
]);

const modelSource = z.discriminatedUnion("type", [
    ...materialSource.options,
    z.object({ type: z.literal("previous") }).strict(),
    z.object({ type: z.literal("saved_node") }).strict(),
    z.object({ type: z.literal("artifact"), artifactId: stepIdSchema }).strict(),
]);

const coordinate = z.number().finite();
const point = z.tuple([coordinate, coordinate, coordinate]).describe("世界坐标 [X,Y,Z]，单位米，Y 轴向上");
const addition = z.object({
    source: modelSource,
    translationMm: z.tuple([coordinate, coordinate, coordinate]).optional(),
    rotationYDeg: coordinate.optional(),
}).strict();

type Environment = {
    active: AbortSignal;
    getSavedModel: () => ReturnType<typeof savedModel>;
    task: SketchupTask;
    attachments: AgentAttachment[];
    bridge: () => ViewerBridge | null;
    generate: typeof generateAgentGlb;
    readModel: typeof readModel;
    readAttachment: (attachment: AgentAttachment, signal: AbortSignal) => Promise<Blob>;
};

export function createTaskTools({ active, task, attachments, bridge, getSavedModel, readAttachment, generate, readModel }: Environment) {
    const combined = (caller: AbortSignal) => AbortSignal.any([active, caller]);
    const attachment = (id: string) => resolveAttachment(id, attachments);
    function storeGlb(bytes: ArrayBuffer, name: string, details: { planar?: boolean; recipe?: ModelRecipe } = {}) {
        const safeName = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\.glb$/i, "").trim() || "模型";
        const file = new File([bytes], `${safeName}.glb`, { type: "model/gltf-binary" });
        const artifactId = task.store({ file, ...details });
        return { artifactId, name: file.name };
    }
    async function readModelSource(source: z.infer<typeof modelSource>, signal: AbortSignal) {
        signal.throwIfAborted();
        if (source.type === "current" || source.type === "previous") {
            const viewer = bridge();
            if (!viewer) throw new Error("查看器尚未准备好。");
            return viewer.readGlb(source.type, signal);
        }
        if (source.type === "artifact") {
            const { file } = task.artifact(source.artifactId);
            const bytes = await readModel(file, file.name, signal);
            return { name: file.name, bytes };
        }
        let reference: AgentAttachment;
        if (source.type === "attachment") {
            reference = attachment(source.attachmentId);
        } else {
            const saved = getSavedModel();
            if (!saved) throw new Error("当前节点没有已保存的模型。请重新导入原建筑的 SKP 或 GLB。");
            reference = { ...saved, id: "saved_node", mimeType: "application/octet-stream", source: "current" };
        }
        if (!isModelFile(reference.name)) throw new Error(`「${reference.name}」不是 SKP 或 GLB 模型。`);
        try {
            const bytes = await readModel(await readAttachment(reference, signal), reference.name, signal);
            return { name: reference.name, bytes };
        } catch (error) {
            signal.throwIfAborted();
            throw new Error(`无法读取「${reference.name}」：${error instanceof Error ? error.message : String(error)}`);
        }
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
    const inspectionTarget = z.union([
        z.literal("selection"),
        z.object({ name: z.string().min(1) }).strict(),
        z.object({ names: z.array(z.string().min(1)).min(1) }).strict(),
    ]);
    return {
        sketchup_plan: sketchupTool(toolDescriptions.sketchup_plan, planSchema, async (input, caller) => {
            combined(caller).throwIfAborted();
            return task.plan(input);
        }),
        sketchup_complete_analysis: sketchupTool(toolDescriptions.sketchup_complete_analysis, analysisSchema, async ({ stepId, evidence }, caller) => {
            return task.step(stepId, "analysis", combined(caller), async () => ({ ok: true, result: { evidence } }), evidence);
        }),
        sketchup_pause: sketchupTool(toolDescriptions.sketchup_pause, pauseSchema, async ({ reason }, caller) => {
            combined(caller).throwIfAborted();
            return task.pause(reason);
        }),
        sketchup_inspect_model: sketchupTool(toolDescriptions.sketchup_inspect_model, z.object({
            source: modelSource.optional(), attachmentId: stepId.optional(), target: inspectionTarget.optional(), stepId: stepId.optional(),
        }).strict(), async (input, caller) => {
            const signal = combined(caller);
            return task.step(input.stepId, "inspect_model", signal, async () => {
                if (input.source && input.attachmentId) return { ok: false, error: "请只指定一个模型来源。" };
                const source: z.infer<typeof modelSource> = input.source ?? (input.attachmentId ? { type: "attachment", attachmentId: input.attachmentId } : { type: "current" });
                if (source.type === "current") {
                    const viewer = bridge();
                    if (!viewer) return { ok: false, error: "查看器尚未准备好。" };
                    try {
                        const result = await viewer.inspectCurrent(input.target, signal);
                        signal.throwIfAborted();
                        return { ok: true, result };
                    } catch (error) {
                        signal.throwIfAborted();
                        return { ok: false, error: error instanceof Error ? error.message : String(error) };
                    }
                }
                if (input.target) return { ok: false, error: "查找指定构件需要先在查看器中打开对应模型。" };
                const { name, bytes } = await readModelSource(source, signal);
                try {
                    const { scene } = await loadLocalGlb(bytes);
                    try {
                        signal.throwIfAborted();
                        return { ok: true, result: { name, ...modelStats(scene) } };
                    } finally { disposeModel(scene); }
                } catch (error) {
                    signal.throwIfAborted();
                    return { ok: false, error: `无法检查「${name}」：${error instanceof Error ? error.message : String(error)}` };
                }
            }, "已读取参考模型的尺寸和几何统计");
        }),
        sketchup_probe_geometry: sketchupTool(toolDescriptions.sketchup_probe_geometry, z.object({
            segments: z.array(z.object({ id: stepId, from: point, to: point }).strict()).min(1), stepId: stepId.optional(),
        }).strict(), async (input, caller) => {
            const signal = combined(caller);
            return task.step(input.stepId, "probe_geometry", signal, async () => {
                const viewer = bridge();
                if (!viewer) return { ok: false, error: "查看器尚未准备好。" };
                try {
                    const result = await viewer.probeCurrent(input.segments, signal);
                    signal.throwIfAborted();
                    return { ok: true, result };
                } catch (error) {
                    signal.throwIfAborted();
                    return { ok: false, error: error instanceof Error ? error.message : String(error) };
                }
            }, "已测量当前模型的网格交点");
        }),
        sketchup_inspect_materials: sketchupTool(toolDescriptions.sketchup_inspect_materials, z.object({ source: materialSource, stepId: stepId.optional() }).strict(), async (input, caller) => {
            const signal = combined(caller);
            return task.step(input.stepId, "inspect_materials", signal, async () => {
                const { name, bytes } = await readModelSource(input.source, signal);
                signal.throwIfAborted();
                return { ok: true, result: { name, materials: inspectGlbMaterials(bytes) } };
            }, "已读取模型材质");
        }),
        sketchup_edit_materials: sketchupTool(toolDescriptions.sketchup_edit_materials, z.object({
            source: materialSource,
            stepId,
            changes: z.array(z.object({ id: z.number().int().nonnegative(), opacity: z.number().finite().min(0).max(1) }).strict()).min(1),
        }).strict(), async (input, caller) => {
            const signal = combined(caller);
            return task.step(input.stepId, "edit_materials", signal, async () => {
                const { name, bytes } = await readModelSource(input.source, signal);
                signal.throwIfAborted();
                const result = editGlbOpacity(bytes, input.changes);
                const ids = new Set(input.changes.map(change => change.id));
                const materials = inspectGlbMaterials(result).filter(material => ids.has(material.id));
                return { ok: true, result: { ...storeGlb(result, `${name.replace(/\.(skp|glb)$/i, "")} · 材质修订`), materials } };
            }, "已生成材质修订 GLB");
        }),
        sketchup_search_materials: sketchupTool(toolDescriptions.sketchup_search_materials, z.object({ query: z.string().optional(), stepId: stepId.optional() }).strict(), async (input, caller) => {
            const matches = searchMaterials(input.query);
            return task.step(input.stepId, "search_materials", combined(caller), async () => matches.length
                ? { ok: true, result: { textures: matches } }
                : { ok: false, error: "内置材质库未找到匹配。请改用更宽泛的关键词，或省略关键词查看全部。" }, "已找到匹配的内置材质");
        }),
        sketchup_generate_glb: sketchupTool(toolDescriptions.sketchup_generate_glb, generateSchema.extend({ stepId }), async ({ stepId, ...input }, caller) => {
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
        sketchup_convert_dxf_to_glb: sketchupTool(toolDescriptions.sketchup_convert_dxf_to_glb, convertDxfSchema.extend({ stepId }), async (input, caller) => {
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
        sketchup_merge_models: sketchupTool(toolDescriptions.sketchup_merge_models, z.object({
            stepId, name: stepId.optional(), base: modelSource, additions: z.array(addition).min(1),
        }).strict(), async (input, caller) => {
            const signal = combined(caller);
            return task.step(input.stepId, "merge_models", signal, async () => {
                const base = await readModelSource(input.base, signal);
                const additions: MergeAddition[] = [];
                for (const { source, ...placement } of input.additions) {
                    additions.push({ ...await readModelSource(source, signal), ...placement });
                }
                const output = await generate({ format: "agent-merge", base, additions }, signal);
                signal.throwIfAborted();
                return { ok: true, result: {
                    ...storeGlb(output.bytes, input.name ?? `${base.name.replace(/\.(skp|glb)$/i, "")} · 合并`),
                    base: base.name,
                    additions: additions.map(({ bytes: _bytes, ...placement }) => placement),
                    ...output.stats,
                } };
            }, "已生成合并 GLB");
        }),
        sketchup_import_model: sketchupTool(toolDescriptions.sketchup_import_model, z.object({ attachmentId: stepId.optional(), artifactId: stepId.optional(), stepId: stepId.optional() }).strict(), async (input, caller) => {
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
