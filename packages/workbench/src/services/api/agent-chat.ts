import { roundSelection, visibleMessages } from "@workbench/services/agent/branch";
import { displayReferences } from "@infinite-canvas/shared/agent-references";
import { prepareReferences, referenceScope } from "@workbench/services/agent/references";
import { artifactTools, deliveryInstruction } from "@workbench/services/agent/artifacts";
import { bindingFor, sessionModel } from "@workbench/stores/use-agent-engine";
import { engines, runAgent } from "@workbench/services/agent/runtime";
import { LocalAgentError } from "@workbench/services/agent/local";
import { agentRun, canvasRuns, chatKey, startAgentRun, type AgentRun } from "@workbench/stores/use-agent-runs";
import { projectContext } from "@workbench/lib/agent/project-tools";
import { persistentMessages, persistentToolInput, temporaryTool } from "@workbench/services/api/agent-context";
import { generationDefaults, generationSystemPrompt } from "@workbench/features/llmroam/system-channel";
import { nanoid } from "nanoid";
import type { ModelMessage } from "ai";
import { formatChatImagePrompt } from "@infinite-canvas/shared/chat";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { toModelError } from "@infinite-canvas/model-runtime/execute";

import { useAgentStore } from "@workbench/stores/use-agent-store";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { agentCallers } from "@workbench/lib/plugins/runtime";
import { agentHistoryReady, confirmChatSubmission, useAgentChatStore, type AgentChatImage, type AgentChatItem, type ChatSubmission } from "@workbench/stores/use-agent-chat-store";
import { channelWrites, resolveModelRequestConfig, useConfigStore } from "@workbench/stores/use-config-store";
import { callScriptsReady } from "@workbench/stores/use-call-script-store";
import { delegationInstructions } from "@workbench/lib/agent/professional-agents";
import { createCanvasTools } from "@workbench/lib/agent/canvas-tools";

const instructions = "你是无限画布助手。先用 canvas_get_state 读取精简概览，需要完整内容时用 canvas_get_nodes 按 ID 查询；选中内容用 selectedOnly，批量修改用 canvas_apply_ops。写操作只返回本次变化，无需每次再读取全图。用 canvas_list_models 查询模型，不猜模型名；普通图像、视频、音频和文本生成用 canvas_create_generation_flow，autoRun=true 提交生成，false 只创建流程。只操作当前项目，尊重节点原始内容与图片比例。需要分组时用 canvas_apply_ops 的 group_nodes 创建真实组，不要用文本标题代替；成员用 set_group_members 调整，ungroup_nodes 解散。移动组会带动成员，删除组会保留成员。用户上传的参考图可以直接查看；将原图或「我的素材」放入画布时用 canvas_insert_media（参考图传 storageKey，素材传 assetId），不要重画、编造图片地址或编码。本地或委派交付的图片用 artifact_list 查询，调用 assets_add（kind=image，artifactId 传交付的 id）后调用 canvas_insert_media，assetId 传返回的素材 id，artifactId 传原交付 id，SketchUp 图片按回执 sourceNodeId 确认连线，失败时不要用占位图继续生成。需要早先的参考图时用 canvas_list_references；要判断图片内容或生成结果时用 canvas_view_image；插入后返回的节点 ID 可以用于生成流程的 referenceNodeIds。生成任务提交后使用 generation_get_status 查询结果，不要把已提交说成已完成。工具失败或操作中断后先确认画布实际状态，不重复提交付费生成。不要向用户暴露密钥、内部错误或工具的原始响应。使用中文回答。";

type AgentMessageOptions = { queued?: import("@workbench/stores/use-agent-queue").Queued; saved?(): Promise<void>; resumeGoal?: boolean; images?: AgentChatImage[]; compact?: boolean; submission?: ChatSubmission; signal?: AbortSignal; onSaved?: (state: "current" | "advanced" | "previous") => void; onSaveError?: (error: unknown) => void };

const stopAfterDelegation = (output: unknown) => (output as { stopDelegation?: boolean })?.stopDelegation === true;

export function createChatSubmission(projectId: string, prompt: string, images?: AgentChatImage[], reservedThread?: string, previous?: ChatSubmission, mentions?: AgentChatItem["mentions"]): ChatSubmission {
    const selected = useAgentChatStore.getState().activeThreadIds[projectId];
    return {
        projectId, selected, threadId: selected ?? reservedThread ?? nanoid(), item: { id: previous?.item.id ?? nanoid(), role: "user", text: prompt, mentions, round: { startedAt: Date.now() }, images: images?.map((image) => ({ ...image })) },
        previous: previous?.item, base: previous?.write?.before,
        message: { role: "user", content: images?.length || mentions?.context ? [
            { type: "text", text: images?.length ? formatChatImagePrompt(prompt, images) : prompt },
            ...(mentions?.context ? [{ type: "text" as const, text: mentions.context }] : []),
            ...(images ?? []).map((image) => ({ type: "file" as const, data: image.storageKey, mediaType: image.mimeType })),
        ] : prompt },
    };
}

export async function stopAgentMessage(projectIds: readonly string[]) {
    const runs = canvasRuns().filter(run => projectIds.includes(run.projectId!));
    for (const run of runs) run.controller.abort();
    await Promise.all(runs.map(run => run.done));
}

export async function sendAgentMessage(projectId: string, prompt: string, options: AgentMessageOptions = {}) {
    const agent = useAgentStore.getState();
    const context = agent.canvasContext;
    const history = useAgentChatStore.getState();
    const selected = options.queued?.target.sessionId ?? history.activeThreadIds[projectId];
    if ((!prompt && !options.images?.length && !options.compact && !options.resumeGoal) || history.receiving.has(selected) || history.deletions.has(selected) || !useCanvasStore.getState().openProject(projectId)) return;
    if (!options.queued && (!context || context.snapshot.projectId !== projectId || context.signal.aborted || options.signal?.aborted)) return;
    const view = options.queued ? undefined : context;
    const submission = options.compact || options.resumeGoal ? undefined : options.submission ?? createChatSubmission(projectId, prompt, options.images);
    if (options.queued && submission && selected) {
        submission.selected = submission.threadId = selected;
        submission.item.id = options.queued.id;
        const source = history.threads.find(t => t.projectId === projectId && t.id === selected);
        if (!source || source.items.some(i => i.id === submission.item.id)) throw Error("请核对原会话提交记录。");
        const binding = bindingFor(source), choice = options.queued.selection;
        if (binding.engineId === "codex" && choice.engine === "codex") submission.codexBinding = { ...binding, model: choice.model, effort: choice.effort,
            interaction: { mode: choice.mode === "plan" || choice.mode === "goal" ? choice.mode : "none" } };
    }
    if (submission && (submission.started || submission.projectId !== projectId || submission.selected !== selected)) return;
    const threadId = submission?.threadId ?? selected;
    if (!threadId || agentRun(chatKey(projectId, threadId))) return;
    const run = startAgentRun({ projectId, threadId }, history.threads.find(t => t.id === threadId)?.title || displayReferences(prompt).slice(0, 40) || "画布助手");
    const { controller } = run;
    let succeeded = false;
    const stop = () => controller.abort(view?.signal.reason);
    view?.signal.addEventListener("abort", stop, { once: true });
    try {
        await Promise.all([agentHistoryReady, callScriptsReady]);
        controller.signal.throwIfAborted();
        const current = useAgentChatStore.getState();
        if (!useCanvasStore.getState().openProject(projectId)) return;
        if (selected && !current.threads.some((thread) => thread.id === selected && thread.projectId === projectId)) return;
        if (submission) {
            const source = current.threads.find(t => t.id === selected);
            const binding = submission.codexBinding ?? bindingFor(source);
            if (!await prepareReferences(run, submission.item.text ?? "", referenceScope(binding, projectId))) return;
            const state = await confirmChatSubmission(submission, controller.signal);
            controller.signal.throwIfAborted();
            submission.started = true;
            await options.saved?.();
            options.onSaved?.(state);
            if (!selected && !useAgentChatStore.getState().activeThreadIds[projectId]) current.selectThread(projectId, submission.threadId);
            if (state !== "current") return;
        }
        succeeded = await runAgentMessage(projectId, threadId, options, run);
        await history.flush(projectId);
    } catch (error) {
        succeeded = false;
        if (!controller.signal.aborted) {
            console.error("[agent] message failed", error);
            if (submission && !submission.started) {
                options.onSaveError?.(error);
                const current = useAgentChatStore.getState();
                if (error instanceof PluginError && error.code === "PLUGIN_CONFLICT" && !selected && !current.activeThreadIds[projectId] && current.threads.some((row) => row.id === submission.threadId && row.projectId === projectId)) current.selectThread(projectId, submission.threadId);
            }
        }
    } finally {
        view?.signal.removeEventListener("abort", stop);
        run.finish(succeeded ? "已完成" : "失败");
    }
}

async function runAgentMessage(projectId: string, threadId: string, options: AgentMessageOptions, run: AgentRun) {
    const { controller } = run;
    const history = useAgentChatStore.getState();
    const thread = useAgentChatStore.getState().threads.find((item) => item.id === threadId)!;
    let items: AgentChatItem[] = [...thread.items];
    const messages: ModelMessage[] = [...thread.messages];
    let contextMessages = [...(thread.contextMessages ?? thread.messages)];
    let contextTokens = thread.contextTokens;
    const { signal } = controller;
    const submitted: AgentChatItem | undefined = options.compact ? undefined : options.resumeGoal
        ? { id: nanoid(), role: "notice", text: "继续目标", round: { startedAt: Date.now() } } : items.findLast(item => item.role === "user");
    if (submitted && options.resumeGoal) items.push(submitted);
    run.roundId = options.resumeGoal ? items.findLast(item => item.role === "user")?.id : submitted?.id;
    const toolItemIds = new Map<string, string>();
    let assistantId = "";
    let compacted = false;
    let failureMessage = "请在渠道设置中选择可用的文本模型，再发送消息。";
    run.update({ liveItems: items });
    const updateItem = (id: string, patch: Partial<AgentChatItem>) => {
        items = items.map((item) => item.id === id ? { ...item, ...patch } : item);
        run.update({ liveItems: items });
    };
    run.saveSupplements = async () => {
        if (!submitted?.round) return;
        updateItem(submitted.id, { round: { ...submitted.round, roundId: run.roundId, supplements: run.supplements } });
        history.updateThread(threadId, { items });
        await history.flush(projectId);
    };
    // Delegated Codex turns also report to the originating canvas run, not the selected thread.
    run.recordQuestions = questions => {
        if (signal.aborted) return;
        items = [...items, { id: nanoid(), role: "notice", text: "", questions }];
        run.update({ liveItems: items });
        history.updateThread(threadId, { items });
    };
    const delivery = submitted && artifactTools({ canvasId: projectId, threadId }, submitted.id, signal,
        items.flatMap(item => item.artifacts ?? []), artifacts => {
            updateItem(submitted.id, { artifacts });
            history.updateThread(threadId, { items });
        });
    agentCallers.set(signal, { threadId, deliver(callId, files) {
        if (!signal.aborted && items.some(item => item.id === toolItemIds.get(callId) && item.status === "running")) delivery?.accept(files);
    }, report(callId, childParts) {
        const id = toolItemIds.get(callId);
        if (id && !signal.aborted && items.some(item => item.id === id && item.status === "running")) updateItem(id, { childParts });
    } });
    let selection: ReturnType<typeof roundSelection>;
    const endRound = (outcome: "done" | "failed" | "stopped" | "paused") => {
        if (submitted?.round) updateItem(submitted.id, { round: { ...submitted.round, selection,
            messageEnd: selection?.engine === "system" ? messages.length : undefined, roundId: run.roundId, lastItemId: items.at(-1)?.id, supplements: run.supplements, endedAt: Date.now(), outcome } });
    };
    try {
        await channelWrites.flush();
        signal.throwIfAborted();
        const base = useConfigStore.getState().config;
        const choice = options.queued?.selection;
        const binding = choice?.engine === "system" ? { engineId: "system" as const, textModel: choice.textModel } : bindingFor(thread);
        const model = sessionModel(binding, base.textModel);
        selection = roundSelection(binding, model);
        const config = generationDefaults(base, model, "text");
        const requestConfig = engines[binding.engineId].capabilities.nativeSession ? undefined : resolveModelRequestConfig(config, model);
        if (requestConfig && choice?.engine === "system") requestConfig.agentSettings = choice.settings;
        if (requestConfig) requestConfig.reasoningEffort = requestConfig.agentSettings?.reasoningEffort ?? config.reasoningEffort;
        failureMessage = "本次回复未完成，请稍后重试，或在渠道设置中检查模型与调用方式。";
        const project = options.compact ? undefined : await projectContext(`canvas:${projectId}`,
            { agent: "画布助手", canvasId: projectId, threadId }, items.findLast(item => item.role === "user")?.text ?? "", signal);
        let stoppedByDelegation = false;
        const waitingForCad = new Set<string>();
        const canvasTools = () => createCanvasTools(projectId, signal, waitingForCad, delivery);
        let tools = { ...await canvasTools(), ...project?.tools, ...delivery?.tools };
        const systemPrompt = () => `${instructions}\n${delivery ? deliveryInstruction : ""}\n${delegationInstructions(tools)}\n当前画布 ID：${projectId}\n${generationSystemPrompt(config, model, "text")}\n${project?.prompt ?? ""}`;
        const result = await runAgent({
            resumeGoal: options.resumeGoal, binding, recordContext: thread.origin?.kind === "record" ? JSON.stringify(visibleMessages(thread.items.filter(item => item.id !== submitted?.id))) : undefined, id: threadId, approvalId: run.key, referenceRun: run, member: `canvas:${projectId}`,
            save: async binding => { history.updateThread(threadId, { binding }); await history.flush(projectId); },
        }, {
            capability: "text",
            config: requestConfig,
            tools,
            stopAfterTool: stopAfterDelegation,
            stopWhen: ({ steps }) => steps.at(-1)?.toolResults.some(({ output }) => stopAfterDelegation(output)) ?? false,
            prepareAgentTools: async (activeTools) => {
                const refreshed = await canvasTools();
                for (const name of Object.keys(activeTools)) if (name.startsWith("plugin_")) delete activeTools[name];
                Object.assign(activeTools, refreshed);
                tools = activeTools;
            },
            messages: [{ role: "system", content: systemPrompt() }, ...contextMessages],
            mapAgentStepMessages: (messages) => [{ role: "system", content: systemPrompt() }, ...messages.slice(1)],
            signal,
            contextTokens,
            compactContext: options.compact,
            onAgentCompacting: (compacting) => run.update({ compacting }),
            onNativeCompacted: () => {
                compacted = true;
                items = [...items, { id: nanoid(), role: "notice", text: "Codex 已压缩上下文。完整聊天记录仍可查看。" }];
                history.updateThread(threadId, { items, contextTokens: undefined });
            },
            onAgentContextCompacted: (compactedMessages, usage) => {
                signal.throwIfAborted();
                compacted = true;
                contextMessages = persistentMessages(compactedMessages.slice(1));
                contextTokens = undefined;
                items = [...items, { id: nanoid(), role: "notice", text: "已总结较早内容，保留最近两轮原文。完整聊天记录仍可查看。", usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, reasoningTokens: usage.outputTokenDetails.reasoningTokens, cacheReadTokens: usage.inputTokenDetails.cacheReadTokens } }];
                run.update({ liveItems: items });
                history.updateThread(threadId, { items, contextMessages: [...contextMessages], contextTokens });
            },
            onAgentStepStart: () => {
                signal.throwIfAborted();
                if (useAgentChatStore.getState().storageError) {
                    failureMessage = "聊天记录保存失败，请检查浏览器存储空间后重试。";
                    throw new Error("CHAT_STORAGE_UNAVAILABLE");
                }
            },
            onAgentEvent: (event) => {
                if (signal.aborted) return;
                if ("toolName" in event && typeof event.toolName === "string" && temporaryTool(event.toolName)) return;
                if (event.type === "start-step") {
                    assistantId = nanoid();
                    items = [...items.map(item => item.role === "assistant" && item.status === "running" ? { ...item, status: "done" as const } : item), { id: assistantId, role: "assistant", text: "", status: "running" }];
                    run.update({ liveItems: items });
                } else if (event.type === "finish-step") {
                    contextTokens = event.usage.inputTokens !== undefined && event.usage.outputTokens !== undefined ? event.usage.inputTokens + event.usage.outputTokens : undefined;
                    updateItem(assistantId, {
                        status: "done", ...(event.proposal && { phase: event.proposal }),
                        outputTokensPerSecond: event.usage.outputTokens !== undefined && event.performance.timeToFirstOutputMs !== undefined && event.performance.responseTimeMs > event.performance.timeToFirstOutputMs
                            ? event.performance.outputTokensPerSecond : undefined,
                        usage: {
                            inputTokens: event.usage.inputTokens,
                            outputTokens: event.usage.outputTokens,
                            reasoningTokens: event.usage.outputTokenDetails.reasoningTokens,
                            cacheReadTokens: event.usage.inputTokenDetails.cacheReadTokens,
                        },
                    });
                    history.updateThread(threadId, { items, messages: [...messages], contextMessages: [...contextMessages], contextTokens });
                } else if (event.type === "text-delta") {
                    const item = items.find((item) => item.id === assistantId)!;
                    updateItem(assistantId, { text: item.text + event.text, phase: event.phase });
                } else if (event.type === "tool-call") {
                    const id = nanoid();
                    toolItemIds.set(event.toolCallId, id);
                    items = [...items, { id, role: "tool", text: event.toolName === "web_search" ? "正在联网搜索" : "正在操作画布", toolName: event.toolName, toolInput: persistentToolInput(event.toolName, event.input), status: "running" }];
                    run.update({ liveItems: items });
                } else if (event.type === "tool-result") {
                    if (stopAfterDelegation(event.output)) stoppedByDelegation = true;
                    const failed = (event.output as { ok: boolean }).ok === false;
                    const search = event.toolName === "web_search";
                    const text = failed
                        ? (search ? "联网搜索未完成。" : "操作未完成，请检查画布后继续。")
                        : (search ? "联网搜索完成" : "操作完成");
                    updateItem(toolItemIds.get(event.toolCallId)!, { status: failed ? "failed" : "done", text, toolOutput: event.output });
                } else if (event.type === "tool-error") {
                    updateItem(toolItemIds.get(event.toolCallId)!, { status: "failed", text: "操作未完成，请检查画布后继续。" });
                }
            },
            onAgentStepEnd: (step) => {
                const saved = persistentMessages(step.response.messages);
                messages.push(...saved);
                contextMessages.push(...saved);
            },
        });
        if (options.compact) {
            if (!compacted) throw new Error("CHAT_COMPACTION_FAILED");
            return true;
        }
        if (typeof result === "string" || !result.messages || !assistantId) {
            failureMessage = "当前调用方式尚未支持画布操作，请在渠道设置中选择支持工具调用的文本调用方式。";
            throw new Error("TEXT_TOOLS_UNSUPPORTED");
        }
        signal.throwIfAborted();
        if (!result.text && !toolItemIds.size) throw new Error("TEXT_EMPTY");
        const tool = toolItemIds.size ? items.findLast(item => item.role === "tool") : undefined;
        const outcome = (tool?.toolOutput as { result?: { status?: string } })?.result?.status;
        if (waitingForCad.size || outcome === "paused") run.outcome = "paused";
        endRound(stoppedByDelegation || tool?.status === "failed" ? "failed" : outcome === "paused" || run.goalOutcome ? "paused" : "done");
        history.updateThread(threadId, { items, messages: [...messages], contextMessages: [...contextMessages], contextTokens });
        return !stoppedByDelegation;
    } catch (error) {
        const modelError = toModelError(error);
        if (modelError instanceof ModelExecutionError && (modelError.code !== "MODEL_FAILED" || modelError.detail)) failureMessage = modelError.message;
        if (error instanceof Error && error.message === "TEXT_PROXY_FAILED") failureMessage = "使用本地代理的请求未能完成，请确认代理已启动，并在设置的「本地代理」中测试连接。";
        if (error instanceof Error && error.message === "TEXT_NETWORK_FAILED") failureMessage = "无法连接所选渠道，请检查网络与渠道地址；如果服务不允许网页直接访问，可在设置中配置本地代理后重试。";
        if (error instanceof Error && error.message === "CHAT_COMPACTION_FAILED") failureMessage = "上下文压缩未完成，本次发送已停止。原有内容仍保留，请重试压缩后继续。";
        if (error instanceof Error && error.message === "CHAT_CONTEXT_TOO_RECENT") failureMessage = "最近两轮内容需要保留，目前没有更早的内容可以压缩。请新建对话，或选择上下文容量更大的模型。";
        if (error instanceof Error && error.message === "CHAT_REFERENCE_MISSING") failureMessage = "参考图暂时无法读取，请重新添加图片后发送。";
        if (error instanceof Error && error.message === "TEXT_REASONING_UNSUPPORTED") failureMessage = "当前模型的调用方式不支持所选思考强度，请选择自动或其他档位。";
        if (error instanceof LocalAgentError) failureMessage = error.message;
        const text = signal.aborted ? "已停止本次回复，已完成的画布操作会保留。" : failureMessage;
        items = items.map(item => item.status !== "running" ? item : {
            ...item, status: "failed",
            childParts: item.childParts?.map(part => part.kind === "tool" && part.call.status === "running"
                ? { kind: "tool", call: { ...part.call, status: signal.aborted ? "stopped" : "failed" } } : part),
        });
        items.push({ id: nanoid(), role: "error", text });
        endRound(signal.aborted ? "stopped" : "failed");
        history.updateThread(threadId, { items, messages: [...messages], contextMessages: [...contextMessages], contextTokens });
        return false;
    }
}
