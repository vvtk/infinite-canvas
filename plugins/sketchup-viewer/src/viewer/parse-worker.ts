import { buildInstancedScene, toInstancedGLB } from "openskp";
import { NoSketchUpFacesError, writeSketchUp, type SketchUpExport } from "./write-sketchup";

import { loadRecipeTextures } from "../agent/material-images";
import { buildDxfModel } from "../agent/dxf-model";
import { mergeAgentGlb, type MergeModel, type MergeAddition } from "../agent/merge-models";
import { buildRecipe, exportAgentGlb } from "../agent/model-geometry";
import { convertDxfSchema, generateSchema, type ModelRecipe } from "../agent/model-recipe";

export type AgentModelRequest =
    | { format: "agent-model"; recipe: ModelRecipe }
    | { format: "agent-dxf"; file: Blob; millimetersPerUnit?: number }
    | { format: "agent-merge"; base: MergeModel; additions: MergeAddition[] };
export type AgentModelResult = Awaited<ReturnType<typeof exportAgentGlb>> & {
    planar?: boolean;
    skipped?: Record<string, number>;
    encoding?: string;
    assumptions: string[];
};

export type ConversionRequest = { format: "glb"; file: Blob } | { format: "skp"; model: SketchUpExport };

self.onmessage = async ({ data: request }: MessageEvent<ConversionRequest | AgentModelRequest>) => {
    try {
        if (request.format === "agent-model") {
            const recipe = generateSchema.parse(request.recipe);
            const textures = await loadRecipeTextures(recipe.parts.flatMap(part => part.texture ? [part.texture.id] : []));
            const output = await exportAgentGlb(buildRecipe(recipe, textures));
            self.postMessage({ ...output, assumptions: recipe.assumptions }, { transfer: [output.bytes] });
            return;
        }
        if (request.format === "agent-dxf") {
            const input = convertDxfSchema.parse({ attachmentId: "worker", millimetersPerUnit: request.millimetersPerUnit });
            const { root, ...details } = buildDxfModel(await request.file.arrayBuffer(), input.millimetersPerUnit);
            const output = await exportAgentGlb(root);
            self.postMessage({ ...output, ...details }, { transfer: [output.bytes] });
            return;
        }
        if (request.format === "agent-merge") {
            const output = await mergeAgentGlb(request.base, request.additions);
            self.postMessage({ ...output, assumptions: [] }, { transfer: [output.bytes] });
            return;
        }
        let output: Uint8Array;
        if (request.format === "skp") {
            output = await writeSketchUp(request.model);
        } else {
            const scene = buildInstancedScene(await request.file.arrayBuffer());
            if (!scene.meshResources.length) {
                self.postMessage({ error: "这个模型没有可显示的面" });
                return;
            }
            output = toInstancedGLB(scene, { textures: true });
        }
        const bytes = output.byteOffset === 0 && output.byteLength === output.buffer.byteLength ? output.buffer : output.slice().buffer;
        self.postMessage({ bytes }, { transfer: [bytes as ArrayBuffer] });
    } catch (error) {
        if (request.format === "agent-model" || request.format === "agent-dxf" || request.format === "agent-merge") {
            self.postMessage({ error: error instanceof Error ? error.message : "生成 GLB 失败。" });
            return;
        }
        console.error("[sketchup-viewer] 转换模型失败", error);
        const message = request.format === "glb" ? "无法打开此 .skp 文件，文件可能已损坏或版本不受支持"
            : error instanceof NoSketchUpFacesError ? error.message : "无法导出此 GLB 为 SKP，请重试";
        self.postMessage({ error: message });
    }
};
