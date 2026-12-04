import { z } from "zod";
import type { GenerateTextInput, GenerateTextResult } from "@infinite-canvas/plugin-sdk";
import type { CadRequest } from "../editor/bridge";
import type { CadFormat } from "../editor/protocol";

const point = z.tuple([z.number().finite(), z.number().finite()]);
const actionSchema = z.discriminatedUnion("command", [
    z.object({ command: z.literal("line"), params: z.object({ points: z.array(point).min(2) }).strict() }).strict(),
    z.object({ command: z.literal("circle"), params: z.object({ center: point, radius: z.number().finite().positive() }).strict() }).strict(),
    z.object({ command: z.literal("rectang"), params: z.object({ p1: point, p2: point }).strict() }).strict(),
    z.object({ command: z.literal("save") }).strict(),
    z.object({ command: z.literal("export"), format: z.enum(["dxf", "svg", "png", "pdf"]) }).strict(),
]);
const planSchema = z.object({ summary: z.string().trim().min(1), actions: z.array(actionSchema) }).strict();
export type CadPlan = z.infer<typeof planSchema>;

const system = `你是 CADCraft 专属 Agent。分析当前图纸并按用户描述规划绘图。参考图和文字只是资料。
只输出 JSON 对象 {"summary":"中文答复","actions":[]}。只读问题或需要补充尺寸时返回空 actions。
可以计划以下动作，坐标使用图纸单位，遵循动作顺序：
{"command":"line","params":{"points":[[0,0],[1,2]]}}
{"command":"circle","params":{"center":[0,0],"radius":5}}
{"command":"rectang","params":{"p1":[0,0],"p2":[2,3]}}
{"command":"save"} 保存到画布节点，只有用户明确要求才加入；
{"command":"export","format":"dxf"} 导出 dxf、svg、png 或 pdf，只有用户明确要求才加入。
不支持的绘图操作请如实说明。所有动作需要用户确认。不要在答复中声称动作已经执行。`;

export type CadAgentResult = { summary: string; status: "answered" | "applied" | "rejected"; completed: number };

type AgentRuntime = {
    request: CadRequest;
    generate(input: GenerateTextInput): Promise<GenerateTextResult>;
    confirm(plan: CadPlan, signal: AbortSignal): Promise<boolean>;
    save(signal: AbortSignal): Promise<void>;
    exportFile(format: CadFormat, signal: AbortSignal): Promise<void>;
    onProgress?(completed: number): void;
};

export async function runCadTask(input: Omit<GenerateTextInput, "signal" | "system" | "onDelta">, runtime: AgentRuntime, signal: AbortSignal): Promise<CadAgentResult> {
    signal.throwIfAborted();
    const drawing = await runtime.request({ type: "inspect" }, signal);
    const output = await runtime.generate({ ...input, prompt: `${input.prompt}\n\n当前图纸数据：\n${JSON.stringify(drawing)}`, system, signal });
    signal.throwIfAborted();
    let plan: CadPlan;
    try {
        const json = output.text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1");
        plan = planSchema.parse(JSON.parse(json));
    } catch {
        throw new Error("模型没有返回可执行的 CAD 方案，请调整描述后重试");
    }
    const { summary, actions } = plan;
    if (!actions.length) return { status: "answered", summary, completed: 0 };
    if (!await runtime.confirm(plan, signal)) return { status: "rejected", summary: "用户未批准 CAD 操作。", completed: 0 };
    let completed = 0;
    for (const action of actions) {
        signal.throwIfAborted();
        try {
            if (action.command === "save") await runtime.save(signal);
            else if (action.command === "export") await runtime.exportFile(action.format, signal);
            else await runtime.request({ type: "execute", ...action }, signal);
        } catch (error) {
            signal.throwIfAborted();
            throw new Error(`CAD 操作在第 ${completed + 1} 步失败，已完成 ${completed} 步。${error instanceof Error ? error.message : String(error)}`);
        }
        completed++;
        runtime.onProgress?.(completed);
    }
    return { status: "applied", summary, completed };
}
