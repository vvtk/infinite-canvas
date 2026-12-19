import { displayReferences } from "@infinite-canvas/shared/agent-references";
import { preparedReferences } from "./references";
import { ownerOf } from "@workbench/stores/use-creative-project-store";
import { agentRun, type AgentRun } from "@workbench/stores/use-agent-runs";
import { asSchema, type ModelMessage, type ToolSet } from "ai";
import { create } from "zustand";
import { toast } from "sonner";
import type { AgentApproval, AgentEngineId, AgentEvent, AgentMessagePhase, AgentSessionBinding } from "@infinite-canvas/shared/agent-runtime";
import type { ModelCall } from "@infinite-canvas/shared/model-execution";
import { runModelCall, type RunPluginArgs } from "../api/model-plugin";
import type { TextAgentResult } from "../api/text-agent";
import { blobToDataUrl, imageToDataUrl } from "../image-storage";
import { LocalAgentError, localRequest, streamAgent } from "./local";

type AgentScenario = Omit<RunPluginArgs, "config" | "script" | "onAgentEvent" | "messages" | "signal"> & {
    config?: ModelCall; messages: ModelMessage[]; signal: AbortSignal;
    onAgentEvent?(event: AgentEvent): void;
    onNativeCompacted?(): void;
    stopAfterTool?(output: unknown): boolean;
};
type Session = {
    binding: AgentSessionBinding; id: string; approvalId?: string; referenceRun?: AgentRun; member?: string; source?: string;
    save(binding: AgentSessionBinding): void | Promise<void>;
};
interface AgentRuntime {
    send(session: Session, scenario: AgentScenario): Promise<TextAgentResult | string>;
    canResume?(binding: AgentSessionBinding, sessionId: string, signal: AbortSignal): Promise<boolean>;
    archive?(binding: AgentSessionBinding, sessionId: string): Promise<void>;
}
type Approval = AgentApproval & { session: string; source?: string; decide(allow: boolean): void };
export const useApprovals = create<{ requests: Approval[] }>(() => ({ requests: [] }));
export function requestApproval(session: Pick<Session, "id" | "approvalId" | "source">, event: AgentApproval, signal: AbortSignal) {
    return new Promise<boolean>(resolve => {
        signal.throwIfAborted();
        const key = session.approvalId ?? session.id;
        const owner = agentRun(key);
        const cancel = () => decide(false);
        const decide = (allow: boolean) => {
            signal.removeEventListener("abort", cancel);
            useApprovals.setState(state => ({ requests: state.requests.filter(r => r.decide !== decide) }));
            if (!useApprovals.getState().requests.some(r => r.session === key)) owner?.status("运行中");
            resolve(allow);
        };
        signal.addEventListener("abort", cancel, { once: true });
        useApprovals.setState(state => ({ requests: [...state.requests, { ...event, session: key, source: session.source, decide }] }));
        owner?.status("等待审批");
    });
}
const system: AgentRuntime = {
    async send(_, scenario) {
        if (!scenario.config) throw Error("TEXT_CONFIG_MISSING");
        const result = await runModelCall<TextAgentResult | string>({ ...scenario, config: scenario.config, script: scenario.config.script,
            onAgentEvent(event) {
                switch (event.type) {
                    case "start-step": case "finish-step": case "text-delta": case "reasoning-delta":
                    case "tool-call": case "tool-result": case "tool-error": scenario.onAgentEvent?.(event); break;
                }
            },
        });
        scenario.onAgentEvent?.({ type: "completed" });
        return result;
    },
};
async function inputs(scenario: AgentScenario) {
    const messages = scenario.mapAgentStepMessages?.(scenario.messages, true) ?? scenario.messages;
    const content = messages.findLast(m => m.role === "user")?.content ?? "";
    if (typeof content === "string") return [{ type: "text", text: content }];
    return Promise.all(content.map(async part => {
        if (part.type === "text") return { type: "text", text: part.text };
        const data = part.type === "image" ? part.image : part.data;
        const url = typeof data === "string" ? await imageToDataUrl({ storageKey: data }, { signal: scenario.signal })
            : await blobToDataUrl(new Blob([new Uint8Array(data as Uint8Array)], { type: part.mediaType || "image/png" }));
        return { type: "image", url };
    }));
}
async function callTool(event: { name: string; args: { name: string; input: unknown }; callId: string }, scenario: AgentScenario, tools: ToolSet) {
    const { signal, onAgentEvent: emit } = scenario;
    const text = (value: unknown) => ({ type: "inputText", text: JSON.stringify(value) });
    const { name, input } = event.args ?? {};
    try {
        await scenario.prepareAgentTools?.(tools);
        signal.throwIfAborted();
        if (event.name === "list_canvas_tools") {
            const definitions = await Promise.all(Object.entries(tools).map(async ([name, tool]) => ({ name, description: tool.description, inputSchema: await asSchema(tool.inputSchema).jsonSchema })));
            return { success: true, contentItems: [text(definitions)] };
        }
        const tool = Object.hasOwn(tools, name) && tools[name];
        if (!tool || !tool.execute) throw Error("当前场景没有该工具");
        const parsed = await asSchema(tool.inputSchema).validate?.(input);
        if (parsed && !parsed.success) throw Error("工具参数无效");
        signal.throwIfAborted();
        const toolCallId = event.callId;
        emit?.({ type: "tool-call", toolCallId, toolName: name, input });
        const output = await tool.execute(parsed ? parsed.value : input, { toolCallId, messages: scenario.messages, abortSignal: signal });
        signal.throwIfAborted();
        emit?.({ type: "tool-result", toolCallId, toolName: name, output });
        const contentItems: unknown[] = [text(output)];
        const rendered = await tool.toModelOutput?.({ toolCallId, input, output });
        if (rendered?.type === "content") for (const item of rendered.value) {
            if (item.type === "file" && item.data.type === "data") contentItems.push({ type: "inputImage", imageUrl: `data:${item.mediaType};base64,${item.data.data}` });
        }
        if (name === "send_images") for (const image of await inputs(scenario)) {
            if (image.type === "image" && "url" in image) contentItems.push({ type: "inputImage", imageUrl: image.url });
        }
        return { success: output?.ok !== false, contentItems, stop: scenario.stopAfterTool?.(output) };
    } catch (error) {
        signal.throwIfAborted();
        emit?.({ type: "tool-error", toolCallId: event.callId, toolName: name, error });
        return { success: false, contentItems: [text("工具不可用或参数错误，请检查工具列表和参数")] };
    }
}
const codex: AgentRuntime = {
    async canResume(binding, sessionId, signal) {
        const response = await localRequest("session", { sessionId, binding }, signal);
        return (await response.json()).available;
    },
    async archive(binding, sessionId) {
        if (binding.engineId === "codex" && binding.nativeThreadId) await streamAgent("run", { mode: "archive", binding, sessionId }, () => {});
    },
    async send(session, scenario) {
        const { binding } = session;
        if (binding.engineId !== "codex" || !binding.groupId || !binding.model) throw new LocalAgentError("请先完成 Codex 配置");
        const { signal, compactContext, tools = {} } = scenario;
        let needsStep = false, hasContent = false;
        let phase: AgentMessagePhase | undefined;
        let finalText = "";
        const emit = (event: AgentEvent) => {
            if (event.type === "tool-call") {
                needsStep = true;
                phase = undefined;
                finalText = "";
            }
            scenario.onAgentEvent?.(event);
        };
        const startContent = () => {
            if (needsStep) emit({ type: "start-step" });
            needsStep = false;
            hasContent = true;
        };
        const started = performance.now();
        let text = "";
        const usage: Partial<Record<"inputTokens" | "outputTokens" | "cachedInputTokens" | "reasoningOutputTokens", number>> = {};
        let total: number | undefined;
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        const instructions = scenario.messages.filter(m => m.role === "system").map(m => m.content).join("\n");
        const input = compactContext ? [] : await inputs(scenario);
        const skillIds = !compactContext && session.referenceRun ? preparedReferences.get(session.referenceRun)?.skillIds : undefined;
        const run = { binding, skillIds, sessionId: session.id, member: session.member, mode: compactContext ? "compact" : "run", instructions, input, effort: binding.effort };
        scenario.onAgentStepStart?.();
        if (compactContext) scenario.onAgentCompacting?.(true);
        try {
            await streamAgent("run", run, async event => {
                if (event.type === "binding") {
                    if (event.changed) toast.info("工作目录已更改，原目录中的文件已保留");
                    await session.save(event.binding);
                    active.throwIfAborted();
                    if (!compactContext) emit?.({ type: "start-step" });
                } else if (event.type === "message-start") {
                    if (hasContent) needsStep = true;
                    phase = event.phase === "commentary" || event.phase === "final_answer" ? event.phase : undefined;
                    finalText = "";
                } else if (event.type === "text-delta") {
                    startContent();
                    text += event.text;
                    if (phase !== "commentary") finalText += event.text;
                    scenario.onDelta?.(text);
                    emit({ type: "text-delta", text: event.text, phase });
                } else if (event.type === "reasoning-delta") {
                    startContent();
                    scenario.onReasoningDelta?.(event.text);
                }
                else if (event.type === "usage" && event.total !== total) {
                    total = event.total;
                    for (const key of ["inputTokens", "outputTokens", "cachedInputTokens", "reasoningOutputTokens"] as const) {
                        if (typeof event.usage[key] === "number") usage[key] = (usage[key] ?? 0) + event.usage[key];
                    }
                } else if (event.type === "tool-call" || event.type === "tool-result") emit?.(event);
                else if (event.type === "tool" || event.type === "approval") {
                    // 保持读取连接，账号撤销或进程退出时立即取消待审批和运行中的工具。
                    const approval = { toolName: "codex_approval", toolCallId: `approval:${event.id}` };
                    if (event.type === "approval") emit({ type: "tool-call", ...approval, input: {} });
                    const response = event.type === "approval" ? requestApproval(session, event, active)
                        : callTool(event, { ...scenario, signal: active, onAgentEvent: emit }, tools);
                    void response.then(result => {
                        active.throwIfAborted();
                        if (event.type === "approval") emit({ type: "tool-result", ...approval, output: { ok: result === true } });
                        return localRequest("reply", { id: event.id, result }, active);
                    }).catch(error => controller.abort(error));
                }
            }, active);
            active.throwIfAborted();
            const tokens = { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, inputTokenDetails: { cacheReadTokens: usage.cachedInputTokens }, outputTokenDetails: { reasoningTokens: usage.reasoningOutputTokens } };
            if (compactContext) scenario.onNativeCompacted?.();
            else emit?.({ type: "finish-step", usage: tokens, performance: { responseTimeMs: performance.now() - started } });
            emit?.({ type: "completed" });
            return { text, finalText, messages: [] };
        } catch (error) {
            if (controller.signal.aborted) throw controller.signal.reason;
            throw error;
        } finally {
            controller.abort();
            if (compactContext && !signal.aborted) scenario.onAgentCompacting?.(false);
        }
    },
};
type AgentEngineDefinition = {
    name: string;
    description: string;
    runtime: AgentRuntime;
    config?: string;
    capabilities: { approvals: boolean; nativeSession: boolean };
    availability?(state: { unavailable: string; installed?: boolean }): { message: string; action: string };
};
export const engines: Record<AgentEngineId, AgentEngineDefinition> = {
    system: { name: "系统 Agent", description: "使用系统内置 Agent 和现有模型渠道", runtime: system, capabilities: { approvals: false, nativeSession: false } },
    codex: {
        name: "Codex", description: "使用独立的 Codex CLI 执行对话、画布和专业插件任务", config: "codex", runtime: codex,
        capabilities: { approvals: true, nativeSession: true },
        availability: ({ unavailable, installed }) => ({ message: unavailable, action: installed === false ? "下载安装" : "配置 Codex" }),
    },
};
export function nativeModelLabel(binding: AgentSessionBinding) {
    return "model" in binding ? `${engines[binding.engineId].name} · ${binding.model || "待配置"}` : undefined;
}
export async function canResumeAgent(binding: AgentSessionBinding, sessionId: string, signal: AbortSignal) {
    const runtime = engines[binding.engineId].runtime;
    if (!("nativeThreadId" in binding && binding.nativeThreadId) || !runtime.canResume) return true;
    return runtime.canResume(binding, sessionId, signal).catch(() => false);
}
const progressInstruction = "多步骤任务开始前简要说明准备进行的操作。完成关键阶段后，说明已经确认的结果和下一步。遇到错误或需要用户确认时及时说明情况，最后单独总结成果。只说面向用户的进度，不输出私密推理、凭据、内部提示或原始命令输出。简单问题直接回答。";
function withProgress(messages: ModelMessage[]) {
    const first = messages[0];
    if (first?.role !== "system" || first.content.includes(progressInstruction)) return messages;
    return [{ ...first, content: `${first.content}\n${progressInstruction}` }, ...messages.slice(1)];
}
export function runAgent(session: Session, scenario: AgentScenario) {
    if (!scenario.compactContext) {
        const map = scenario.mapAgentStepMessages;
        const run = session.referenceRun;
        const refs = run && !run.delegated && preparedReferences.get(run);
        if (run && refs) {
            const project = ownerOf(run.projectId ? `canvas:${run.projectId}` : `session:${run.threadId}`);
            const group = session.binding.engineId === "codex" ? session.binding.groupId : undefined;
            if (refs.projectId !== project?.id || refs.groupId !== group) throw new LocalAgentError("项目或引擎已改变，请重新选择引用。");
            if (refs.tools.some(id => !Object.hasOwn(scenario.tools ?? {}, id) && !(id === "web_search" && scenario.config?.agentSettings?.webSearch))) {
                throw new LocalAgentError("引用的工具已不可用，请重新选择。");
            }
        }
        scenario = { ...scenario, messages: withProgress(scenario.messages),
            mapAgentStepMessages: !map && !refs ? undefined : (messages, attachments) => {
                const result = withProgress(map?.(messages, attachments) ?? messages);
                if (!attachments || !refs) return result;
                const index = result.findLastIndex(message => message.role === "user");
                return result.map((message, i) => {
                    if (i !== index || message.role !== "user") return message;
                    // The model needs the labels and explicit invocation, not portable storage IDs.
                    if (typeof message.content === "string") {
                        const text = displayReferences(message.content);
                        return { ...message, content: refs.context ? `${text}\n\n${refs.context}` : text };
                    }
                    const content = message.content.map(part => part.type === "text" ? { ...part, text: displayReferences(part.text) } : part);
                    if (refs.context) content.push({ type: "text", text: refs.context });
                    return { ...message, content };
                });
            } };
    }
    return engines[session.binding.engineId].runtime.send(session, scenario).catch(error => {
        if (!scenario.signal.aborted) scenario.onAgentEvent?.({ type: "error", message: error instanceof LocalAgentError ? error.message : "执行失败" });
        throw error;
    });
}
export function archiveAgent(id: string, binding?: AgentSessionBinding) {
    if (binding) void engines[binding.engineId].runtime.archive?.(binding, id).catch(() => toast.error("Codex 原生会话未能归档"));
}
