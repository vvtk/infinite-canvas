import type { RunTextAgentInput, TextAgentToolResult } from "@infinite-canvas/plugin-sdk";

export const toolLabels = {
    web_search: "联网搜索",
    sketchup_list_attachments: "列出附件",
    sketchup_read_dxf: "读取 DXF",
    sketchup_import_model: "导入模型",
    sketchup_get_view: "读取当前视图",
    sketchup_set_view: "调整模型视图",
    sketchup_capture_view: "截取当前视图",
};

export type SketchupToolTrace = {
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
    return pick(fields(input), "id", "attachmentId", "name", "source", "start", "end", "match", "view", "tool", "axis", "offset", "reversed", "wireframe", "materials", "background", "shadows");
}

function summarizeOutput(result: TextAgentToolResult) {
    const data = fields(result.result);
    return {
        ...(!result.ok ? { error: result.error } : {}),
        ...pick(data, "name", "mimeType", "source", "lineCount", "entityCount", "layers", "entityTypes", "encoding", "parsed", "parseError", "model", "camera", "display", "selection", "saved"),
        ...(Array.isArray(data.items) ? { items: data.items.map(item => pick(fields(item), "id", "name", "mimeType", "source", "nodeId")) } : {}),
        ...(Array.isArray(data.lines) ? { lineCount: data.lines.length } : {}),
    };
}

function errorText(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

export function traceSketchupTools(input: RunTextAgentInput, signal: AbortSignal, report: (trace: SketchupToolTrace) => void, webSearch?: boolean): RunTextAgentInput {
    let id = 0;
    let searchId = 0;
    const onWebSearch: RunTextAgentInput["onWebSearch"] = ({ query, status }) => {
        if (status === "running") searchId = ++id;
        report({ id: searchId, name: "web_search", status, input: { query }, ...(status === "failed" ? { output: { error: "联网搜索未完成。" } } : {}) });
    };
    return { ...input, ...(webSearch && { onWebSearch }), tools: Object.fromEntries(Object.entries(input.tools).map(([name, tool]) => [name, {
        ...tool,
        async execute(value, caller) {
            const active = AbortSignal.any([signal, caller]);
            active.throwIfAborted();
            const trace: SketchupToolTrace = { id: ++id, name, status: "running", input: summarizeInput(value) };
            report(trace);
            try {
                const result = await tool.execute(value, caller);
                active.throwIfAborted();
                report({ ...trace, status: result.ok ? "done" : "failed", output: summarizeOutput(result) });
                return result;
            } catch (error) {
                report({ ...trace, status: active.aborted ? "stopped" : "failed", output: { error: active.aborted ? "工具已停止。" : errorText(error) } });
                throw error;
            }
        },
    }])) };
}
