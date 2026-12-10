import type { RunTextAgentInput, TextAgentToolResult } from "@infinite-canvas/plugin-sdk";
import { errorText } from "../editor/protocol";

export const toolLabels = {
    web_search: "联网搜索",
    cad_inspect: "读取图纸与进度",
    cad_get_view: "读取 CAD 视图",
    cad_set_view: "调整 CAD 视图",
    cad_capture_view: "截图到画布",
    cad_read_dxf: "读取 DXF 原文",
    cad_inspect_model: "检查 GLB 模型",
    cad_list_model_parts: "查询 GLB 部件",
    cad_find_model_surfaces: "查询 GLB 水平面",
    cad_extract_model_edges: "提取 GLB 三维边线",
    cad_clip_model_edges: "裁剪 GLB 三维边线",
    cad_project_model_edges: "投影 GLB 边线",
    cad_ezdxf_docs: "查询绘图说明",
    cad_material_list_filters: "查询素材系列与分类",
    cad_material_search: "搜索 CAD 素材",
    cad_material_get_dxf: "下载并校验素材",
    cad_read_geometry: "读取实体几何",
    cad_plan: "登记绘图计划",
    cad_pause: "暂停绘图计划",
    cad_finish_plan: "复验最终草稿",
    cad_submit_dxf: "提交并校验草稿",
    cad_render_png: "渲染图纸 PNG",
    cad_download_artifacts: "下载图纸产物",
};

export type CadToolTrace = {
    id: number;
    name: string;
    status: "running" | "done" | "failed" | "stopped";
    input: Record<string, unknown>;
    output?: Record<string, unknown>;
};

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => value && typeof value === "object" ? value as Fields : {};
const pick = (data: Fields, ...keys: string[]) => Object.fromEntries(keys.filter(key => data[key] !== undefined).map(key => [key, data[key]]));

function summarizeInput(input: unknown) {
    const data = fields(input);
    const candidate = fields(data.candidate);
    return {
        ...pick(data, "query", "id", "assetId", "attachmentId", "match", "mode", "series", "category", "status", "limit", "offset", "indexVersion", "minScore", "revision", "stepId", "baseRevision", "start", "end", "layer", "type", "reason", "delivery", "minimumSurfaceAreaM2", "view", "parts", "boundsM", "includeLayers", "artifactIds", "edgeSetId", "action", "delta", "center", "height", "factor", "min", "max", "name"),
        ...(Array.isArray(data.steps) ? { steps: data.steps.map(step => pick(fields(step), "id", "title")) } : {}),
        ...(data.candidate ? { candidate: {
            ...pick(candidate, "kind", "name", "units", "delivery", "templateAssetIds", "attachmentId", "projectionId", "view", "mode", "layer", "parts", "boundsM", "cuts", "furniture"),
            ...(typeof candidate.recipe === "string" ? { recipeLength: candidate.recipe.length } : {}),
            ...(Array.isArray(candidate.hunks) ? { changes: candidate.hunks.length } : {}),
            ...(Array.isArray(candidate.placements) ? { placements: candidate.placements.length } : {}),
        } } : {}),
    };
}

function summarizeOutput(name: string, result: TextAgentToolResult) {
    const data = fields(result.result);
    if (name === "cad_material_list_filters" && result.ok) return pick(data, "series", "categories");
    const search = fields(data.search);
    const dxf = fields(data.dxf);
    return {
        ...(!result.ok ? { error: result.error } : {}),
        ...pick(data, "center", "height", "twist", "viewportPx", "extents", "space", "width"),
        ...pick(data, "name", "encoding", "unit", "bounds", "dimensions", "meshes", "triangles", "lineSegments", "parts", "revision", "nextStepId", "completed", "lineCount", "checks", "loaded", "measurements", "object", "metric", "expectedMm", "actualMm", "differenceMm", "handles", "placements", "templateRedraw", "projection", "projections", "section", "surfaces", "layer", "delivery", "projectionId", "attachmentId", "source", "view", "boundsM", "hiddenLines", "includeLayers", "artifactId", "pngArtifacts", "status", "files", "edgeSetId", "edgeSets"),
        ...(data.search ? { search: { ...pick(search, "retrieval", "mode", "total"),
            label: search.retrieval === "hybrid_rrf" ? "混合检索" : search.mode === "keyword" ? "关键词检索" : search.mode === "semantic" ? "语义检索" : "浏览", } } : {}),
        ...(Array.isArray(data.items) ? { items: data.items.map(item => pick(fields(item), "id", "name", "sizeMm")) } : {}),
        ...(data.asset ? { asset: pick(fields(data.asset), "id", "name", "blockName", "sizeMm", "sourceUnits") } : {}),
        ...(data.dxf ? { dxf: pick(dxf, "validated", "lineCount", "drawingUnits", "placeable") } : {}),
        ...(Array.isArray(data.lines) ? { lineCount: data.lines.length } : {}),
        ...(Array.isArray(data.entities) ? { entityCount: data.entities.length } : {}),
    };
}

export function traceCadTools(input: RunTextAgentInput, signal: AbortSignal, report: (trace: CadToolTrace) => void, webSearch?: boolean): RunTextAgentInput {
    let id = 0;
    let searchId = 0;
    const onWebSearch: RunTextAgentInput["onWebSearch"] = ({ query, status }) => {
        if (status === "running") searchId = ++id;
        report({ id: searchId, name: "web_search", status, input: { query },
            ...(status === "failed" ? { output: { error: "联网搜索未完成。" } } : {}),
        });
    };
    return { ...input, ...(webSearch && { onWebSearch }), tools: Object.fromEntries(Object.entries(input.tools).map(([name, tool]) => [name, {
        ...tool,
        async execute(value, caller) {
            const active = AbortSignal.any([signal, caller]);
            active.throwIfAborted();
            const trace: CadToolTrace = { id: ++id, name, status: "running", input: summarizeInput(value) };
            report(trace);
            try {
                const result = await tool.execute(value, caller);
                active.throwIfAborted();
                report({ ...trace, status: result.ok ? "done" : "failed", output: summarizeOutput(name, result) });
                return result;
            } catch (error) {
                report({ ...trace, status: active.aborted ? "stopped" : "failed", output: { error: active.aborted ? "工具已停止。" : errorText(error) } });
                throw error;
            }
        },
    }])) };
}
