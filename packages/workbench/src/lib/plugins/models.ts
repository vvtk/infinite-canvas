import { liveCanvas } from "@workbench/lib/canvas/live-sessions";
import { artifactTools, deliveryInstruction, saveArtifact } from "@workbench/services/agent/artifacts";
import { agentRun, chatKey, runKey } from "@workbench/stores/use-agent-runs";
import type { ModelMessage } from "ai";
import type { CodexSelection, GenerateVideoInput, ModelsCapability, ModelCapability, RunTextAgentResult, TasksCapability } from "@infinite-canvas/plugin-sdk";
import type { DocumentMessage } from "@infinite-canvas/shared/agent-document";
import { attachmentDocuments, getAgentUsage, type AgentAttachment, type AgentArtifact, type AgentTokenUsage } from "@infinite-canvas/plugin-sdk";
import type { CapabilityCallContext } from "@infinite-canvas/plugin-sdk/runtime";
import type { AiTextMessage } from "@infinite-canvas/shared/model-execution";
import { DEFAULT_PLUGIN_REGISTRY, PluginError, pluginJsonSchema } from "@infinite-canvas/shared/plugins";
import { generationDefaults, generationSystemPrompt } from "@workbench/features/llmroam/system-channel";
import { bindingFor, nativeModelsFor, sessionModel, useAgentEngine } from "@workbench/stores/use-agent-engine";
import { useAgentChatStore } from "@workbench/stores/use-agent-chat-store";
import { controlGoal, archiveAgent, canResumeAgent, engines, nativeModelLabel, runAgent } from "@workbench/services/agent/runtime";
import { storage } from "@workbench/services/storage/runtime";
import { agentBindingSchema, type AgentSessionBinding } from "@infinite-canvas/shared/agent-runtime";
import { temporaryTool } from "@workbench/services/api/agent-context";
import { callScriptsReady } from "@workbench/stores/use-call-script-store";
import { requestEdit, requestGeneration, requestImageQuestion } from "@workbench/services/api/image";
import { requestVideoGeneration, storeGeneratedVideo } from "@workbench/services/api/video";
import { imageToDataUrl, readImageBlob } from "@workbench/services/image-storage";
import { channelWrites, getModelConfigIssue, getTextAgentSettings, modelOptionLabel, resolveModelRequestConfig, selectableModelsByCapability, setTextAgentSettings, useConfigStore, type AiConfig } from "@workbench/stores/use-config-store";
import { buildGenerationConfig } from "@workbench/lib/canvas/canvas-generation-helpers";
import { usePluginStore } from "@workbench/stores/use-plugin-store";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { capabilityCaller } from "./capability-caller";
import { openedWorkSignal } from "./project-data";
import { readPluginVideoTask, submitPluginVideo } from "./video-tasks";

function officialNode(context: CapabilityCallContext, nodeId: string) {
    const { pluginId, packageName, scope } = capabilityCaller(context);
    const canvasId = scope.projectId;
    if (!canvasId || (pluginId !== "cadcraft" && pluginId !== "sketchup-viewer") || packageName !== `canvas-plugin-${pluginId}`) return;
    const installed = usePluginStore.getState().plugins.find(row => row.package.infiniteCanvas.id === pluginId && row.package.name === packageName);
    if (!installed || installed.uploaded || !installed.enabled) return;
    const bundled = import.meta.env?.VITE_PLUGIN_REGISTRY_PATH;
    if (!installed.local && installed.registry !== DEFAULT_PLUGIN_REGISTRY && (!bundled || installed.registry !== new URL(bundled, window.location.origin).href)) return;
    const cad = pluginId === "cadcraft";
    const node = (liveCanvas(canvasId)?.getSnapshot() ?? useCanvasStore.getState().openProject(canvasId))?.nodes.find(n => n.id === nodeId);
    if (node?.type !== (cad ? "cadcraft:drawing" : "sketchup-viewer:model")) return;
    return { node, pluginId, canvasId, cad } as const;
}

async function officialAgentContext(context: CapabilityCallContext, conversation: { nodeId: string; threadId: string; userText: string }, signal: AbortSignal) {
    const { nodeId, threadId, userText } = conversation;
    const target = officialNode(context, nodeId);
    if (!target) return;
    const { canvasId, cad } = target;
    const { projectContext } = await import("@workbench/lib/agent/project-tools");
    const { beginProjectRun } = await import("@workbench/stores/use-creative-project-store");
    const endRun = beginProjectRun(`canvas:${canvasId}`);
    try {
        const project = await projectContext(`canvas:${canvasId}`, { agent: cad ? "CAD Agent" : "SketchUp Agent", canvasId, nodeId, threadId }, userText, signal);
        return { ...project, endRun };
    } catch (error) {
        endRun();
        throw error;
    }
}

function modelConfig(capability: ModelCapability, model: string | undefined, overrides?: Partial<AiConfig>) {
    const state = useConfigStore.getState();
    const config = { ...buildGenerationConfig({ ...state.config, channelMode: "local" }, undefined, capability), ...(model === undefined ? {} : { model }), ...overrides };
    const issue = getModelConfigIssue(config, config.model);
    if (issue) {
        state.openConfigDialog(true, "builtin:channels", config.model);
        throw new Error(issue.message);
    }
    return config;
}

function references(values: string[]) {
    return values.map((dataUrl, index) => ({ id: `plugin-ref-${index}`, name: `ref-${index}.png`, type: "image/png", dataUrl }));
}

function videoConfig(input: GenerateVideoInput) {
    return modelConfig("video", input.model, {
        ...(input.size === undefined ? {} : { size: input.size }),
        ...(input.seconds === undefined ? {} : { videoSeconds: input.seconds }),
    });
}

function taskRequest(context: CapabilityCallContext, workId?: string, inputSignal?: AbortSignal) {
    const { pluginId, packageName, scope } = capabilityCaller(context);
    const signals = [context.signal];
    if (workId !== undefined) signals.push(openedWorkSignal(scope.signal, workId));
    if (inputSignal) signals.push(inputSignal);
    const signal = AbortSignal.any(signals);
    signal.throwIfAborted();
    return { owner: { pluginId, packageName, projectId: scope.projectId, workId }, signal };
}

export const workspaceTaskMethods: TasksCapability = {
    read(handle, context) {
        const { owner, signal } = taskRequest(context, handle.workId);
        return readPluginVideoTask(owner, handle, signal);
    },
};

function pluginSession(context: CapabilityCallContext, nodeId: string, threadId: string) {
    const { pluginId, scope } = capabilityCaller(context);
    const key = `agent-binding:${JSON.stringify([scope.projectId, nodeId, threadId])}`;
    const bindings = storage.pluginData(pluginId);
    return { key, bindings, sessionId: `plugin:${pluginId}:${key}` };
}

function selectCodex(binding: AgentSessionBinding, selection?: CodexSelection) {
    if (binding.engineId !== "codex" || !nativeModelsFor(useAgentEngine.getState(), binding).includes(selection?.model ?? binding.model)) {
        throw new PluginError("PLUGIN_CODEX_MODEL_UNAVAILABLE");
    }
    return selection ? { ...binding, ...selection } : binding;
}

/** 工作区与项目使用同一模型服务，实际请求继续交给当前 ModelAdapter。 */
export const workspaceModelMethods: ModelsCapability = {
    async generateImage(input, context) {
        const signal = input.signal ? AbortSignal.any([context.signal, input.signal]) : context.signal;
        signal.throwIfAborted();
        const config = modelConfig("image", input.model, { count: String(input.count ?? 1), ...(input.size === undefined ? {} : { size: input.size }) });
        const images = references(input.references ?? []);
        const items = images.length ? await requestEdit(config, input.prompt, images, { signal }) : await requestGeneration(config, input.prompt, { signal });
        const result = await Promise.all(items.map(async item => {
            try { return await imageToDataUrl({ dataUrl: item.dataUrl }, { signal }); }
            catch (error) { if (signal.aborted) throw error; return item.dataUrl; }
        }));
        signal.throwIfAborted();
        return { images: result };
    },
    async generateVideo(input, context) {
        const signal = input.signal ? AbortSignal.any([context.signal, input.signal]) : context.signal;
        signal.throwIfAborted();
        const config = videoConfig(input);
        const result = await requestVideoGeneration(config, input.prompt, references(input.references ?? []), { signal });
        signal.throwIfAborted();
        const file = await storeGeneratedVideo(result, signal);
        signal.throwIfAborted();
        return { ...(file.storageKey ? { storageKey: file.storageKey } : { url: file.url }), mimeType: file.mimeType, width: file.width, height: file.height, durationMs: file.durationMs };
    },
    async submitVideo(input, context) {
        const { owner, signal } = taskRequest(context, input.workId, input.signal);
        return submitPluginVideo(owner, videoConfig(input), input.prompt, references(input.references ?? []), signal);
    },
    async generateText(input, context) {
        const signal = input.signal ? AbortSignal.any([context.signal, input.signal]) : context.signal;
        signal.throwIfAborted();
        const config = modelConfig("text", input.model, input.reasoningEffort === undefined ? undefined : { reasoningEffort: input.reasoningEffort });
        const content: AiTextMessage["content"] = input.references?.length ? [
            { type: "text", text: input.prompt },
            ...input.references.map(image_url => ({ type: "image_url" as const, image_url })),
        ] : input.prompt;
        const messages: AiTextMessage[] = [...(input.system === undefined ? [] : [{ role: "system" as const, content: input.system }]), { role: "user", content }];
        const text = await requestImageQuestion(config, messages, delta => { signal.throwIfAborted(); input.onDelta?.(delta); }, { signal });
        signal.throwIfAborted();
        return { text };
    },
    async registerAgentArtifacts({ nodeId, threadId, messageId }, context) {
        const target = officialNode(context, nodeId);
        if (!target) throw new PluginError("PLUGIN_NOT_FOUND");
        const { node, canvasId, pluginId, cad } = target;
        const scope = { nodeId, canvasId, pluginId, threadId };
        const meta = node.metadata;
        const view = meta?.sketchupView as { slot?: string; name?: string } | undefined;
        const slot = cad ? meta?.cadSlot : view?.slot;
        const name = cad ? meta?.cadName : view?.name;
        const file = meta?.attachments?.find(a => a.slot === slot);
        if (!file || !slot || typeof name !== "string" || !(cad ? /\.dxf$/i : /\.glb$/i).test(name)) throw new PluginError("PLUGIN_NOT_FOUND");
        const key = `${cad ? "agent-history" : "sketchup-agent-history"}:${JSON.stringify([canvasId, nodeId])}`;
        const history = await storage.pluginData(pluginId).getItem<{ threads: { id: string; turns: { id: string }[] }[] }>(key);
        if (!history?.threads.find(t => t.id === threadId)?.turns.some(t => t.id === messageId)) throw new PluginError("PLUGIN_NOT_FOUND");
        const blob = await storage.media.getItem<Blob>(file.storageKey);
        context.signal.throwIfAborted();
        if (!blob?.size) throw new PluginError("PLUGIN_NOT_FOUND");
        const files = [await saveArtifact(scope, messageId, new File([blob], name), "source")];
        if (meta?.storageKey && meta.mediaKind === "image") {
            try {
                const image = await storage.images.getItem<Blob>(meta.storageKey);
                const ext = image?.type.split("/")[1];
                if (image?.size && ext && /^(png|jpeg|webp)$/.test(ext)) {
                    files.push(await saveArtifact(scope, messageId, new File([image], name.replace(/\.[^.]+$/, `-预览.${ext}`)), "preview"));
                }
            } catch { /* 预览不可用不影响已核验的原件 */ }
        }
        return files;
    },
    async getAgentSession({ nodeId, threadId }, context) {
        const session = threadId && pluginSession(context, nodeId, threadId);
        const saved = session && await session.bindings.getItem<AgentSessionBinding>(session.key);
        const binding = saved ? bindingFor({ binding: agentBindingSchema.parse(saved) }) : bindingFor(threadId ? {} : undefined);
        if (binding.engineId === "system") return { model: saved ? binding.textModel : undefined };
        const codex = { hasThread: !!binding.nativeThreadId, interaction: binding.interaction, groupId: binding.groupId, models: nativeModelsFor(useAgentEngine.getState(), binding), effort: (binding.effort ?? "auto") as CodexSelection["effort"] };
        const result = { model: binding.model, nativeLabel: nativeModelLabel(binding), codex };
        const running = threadId && agentRun(runKey({ projectId: context.scope.projectId, nodeId, threadId }));
        if (!binding.nativeThreadId || !session || running) return result;
        const available = await canResumeAgent(binding, session.sessionId, context.signal);
        return { ...result, missing: !available };
    },
    async setCodexSession({ nodeId, threadId, selection }, context) {
        const session = pluginSession(context, nodeId, threadId);
        const saved = await session.bindings.getItem<AgentSessionBinding>(session.key);
        context.signal.throwIfAborted();
        if (agentRun(runKey({ projectId: context.scope.projectId, nodeId, threadId }))) throw new PluginError("PLUGIN_CHAT_BUSY");
        if (!saved) throw new PluginError("PLUGIN_CODEX_MODEL_UNAVAILABLE");
        const binding = agentBindingSchema.parse(saved);
        const next = selectCodex(binding, selection);
        if (binding.engineId === "codex" && binding.interaction?.mode === "goal" && binding.interaction.execution === "native" && selection.interaction?.mode === "none") {
            const result = await controlGoal(binding, session.sessionId, "clear", undefined, context.signal);
            if (result.status !== null) throw new PluginError("PLUGIN_CHAT_BUSY");
        }
        await session.bindings.setItem(session.key, next);
    },
    async archiveAgentSession({ nodeId, threadId }, context) {
        const session = pluginSession(context, nodeId, threadId);
        const binding = await session.bindings.getItem<AgentSessionBinding>(session.key);
        if (!binding) return;
        context.signal.throwIfAborted();
        await session.bindings.removeItem(session.key);
        archiveAgent(session.sessionId, binding);
    },
    getTextAgentSettings({ model }, { signal }) {
        signal.throwIfAborted();
        return getTextAgentSettings(useConfigStore.getState().config, model);
    },
    async setTextAgentSettings({ model, patch }, { signal }) {
        signal.throwIfAborted();
        await setTextAgentSettings(model, patch);
    },
    async runTextAgent(input, context) {
        const signal = input.signal ? AbortSignal.any([context.signal, input.signal]) : context.signal;
        signal.throwIfAborted();
        await Promise.all([callScriptsReady, channelWrites.flush()]);
        signal.throwIfAborted();
        const base = useConfigStore.getState().config;
        const selectedModel = input.model || base.textModel;
        const { pluginId, scope } = capabilityCaller(context);
        const conversation = input.projectConversation;
        const canvas = scope.projectId;
        const session = conversation && pluginSession(context, conversation.nodeId, conversation.threadId);
        const saved = session && await session.bindings.getItem<AgentSessionBinding>(session.key);
        const nodeRun = canvas && conversation ? agentRun(runKey({ projectId: canvas, nodeId: conversation.nodeId, threadId: conversation.threadId })) : undefined;
        const parentRun = nodeRun?.delegated && canvas && nodeRun.threadId.startsWith("delegate:")
            ? agentRun(chatKey(canvas, nodeRun.threadId.slice("delegate:".length))) : undefined;
        const parent = parentRun && useAgentChatStore.getState().threads.find(thread => thread.id === parentRun.threadId && thread.projectId === canvas);
        const initial = saved ? bindingFor({ binding: agentBindingSchema.parse(saved) }) : input.history?.length || input.context?.summary ? bindingFor({}, selectedModel) : bindingFor(parent, selectedModel);
        // 只有手动发起的首轮可带入草稿；续聊和委派分别使用已保存的绑定和主会话的绑定。
        const draft = !saved && !nodeRun?.delegated && !conversation?.delegated ? conversation?.codexDraft : undefined;
        let binding = !saved && initial.engineId === "codex" ? { ...initial, interaction: undefined, nativeThreadId: undefined, directoryId: undefined } : initial;
        if ((nodeRun?.delegated || conversation?.delegated) && binding.engineId === "codex") binding = { ...binding, interaction: undefined };
        if (draft || (session && binding.engineId === "codex")) binding = selectCodex(binding, draft);
        const choice = nodeRun?.selection;
        if (choice?.engine === "codex" && binding.engineId === "codex") binding = { ...binding, model: choice.model, effort: choice.effort,
            interaction: { mode: choice.mode === "plan" || choice.mode === "goal" ? choice.mode : "none" } };
        const model = choice?.engine === "system" ? choice.textModel : sessionModel(binding, selectedModel);
        const config = generationDefaults(base, model, "text");
        signal.throwIfAborted();
        const save = async (binding: AgentSessionBinding) => {
            signal.throwIfAborted();
            if (session) await session.bindings.setItem(session.key, binding);
        };
        if (!saved) await save(binding);
        const native = engines[binding.engineId].capabilities.nativeSession;
        const call = native ? undefined : resolveModelRequestConfig(config, model);
        if (call && choice?.engine === "system") call.agentSettings = choice.settings;
        if (call) call.reasoningEffort = (choice?.engine === "system" ? choice.settings?.reasoningEffort : input.reasoningEffort) ?? call.agentSettings?.reasoningEffort ?? config.reasoningEffort;
        const images = await Promise.all((input.references ?? []).map(async ({ storageKey, url }) => {
            const blob = await readImageBlob(storageKey, url, { signal });
            return { type: "file" as const, mediaType: blob.type || "image/png", data: new Uint8Array(await blob.arrayBuffer()) };
        }));
        const history: ModelMessage[] = await Promise.all((native ? [] : input.history ?? []).map(async message => {
            if (message.role !== "user" || !message.references?.length) return { role: message.role, content: message.content };
            const files = await Promise.all(message.references.map(async ({ storageKey, url }) => {
                const blob = await readImageBlob(storageKey, url, { signal });
                return { type: "file" as const, mediaType: blob.type || "image/png", data: new Uint8Array(await blob.arrayBuffer()) };
            }));
            return { role: "user" as const, content: [{ type: "text" as const, text: message.content }, ...files] };
        }));
        const messages: ModelMessage[] = [
            { role: "system", content: [generationSystemPrompt(config, model, "text"), input.system].filter(Boolean).join("\n") },
            ...(!native && input.context?.summary ? [{ role: "system" as const, content: input.context.summary }] : []),
            ...history,
        ];
        if (!input.compactContext) messages.push({ role: "user", content: images.length ? [{ type: "text", text: input.prompt }, ...images] : input.prompt });
        if (!native && input.compactContext && messages.filter(message => message.role === "user").length <= 2) throw new Error("至少需要三轮对话才能压缩上下文。");
        const agentContext: Omit<RunTextAgentResult, "text"> = {};
        const stepUsages: AgentTokenUsage[] = [];
        const { APICallError, jsonSchema, tool, zodSchema } = await import("ai");
        let stopped = false;
        const tools = Object.fromEntries(Object.entries(input.tools).map(([name, definition]) => [name, tool({
            description: definition.description,
            inputSchema: jsonSchema(zodSchema(definition.inputSchema).jsonSchema),
            execute: async (value, { abortSignal }) => {
                const active = abortSignal ? AbortSignal.any([signal, abortSignal]) : signal;
                active.throwIfAborted();
                if (stopped) return { ok: false, error: "本轮工具执行已结束" };
                const parsed = await definition.inputSchema.safeParseAsync(value);
                if (!parsed.success) return { ok: false, error: "工具参数无效" };
                active.throwIfAborted();
                const output = await definition.execute(parsed.data, active);
                active.throwIfAborted();
                if (!output.ok && output.stop) stopped = true;
                return pluginJsonSchema.parse(output);
            },
        })]));
        const project = input.projectConversation && !input.compactContext
            ? await officialAgentContext(context, input.projectConversation, signal) : undefined;
        try {
            const prior = project && conversation?.messageId && canvas ? await storage.pluginData(pluginId).getItem<{
                threads: { id: string; turns: (DocumentMessage & { id: string; attachments?: AgentAttachment[]; artifacts?: AgentArtifact[] })[] }[];
            }>(`${pluginId === "cadcraft" ? "agent-history" : "sketchup-agent-history"}:${JSON.stringify([canvas, conversation.nodeId])}`) : undefined;
            const turns = prior?.threads.find(t => t.id === conversation?.threadId)?.turns ?? [];
            const current = turns.find(t => t.id === conversation?.messageId);
            // 仅授权本次已落盘的节点会话中确实存在的文档，不信任调用方传入的文件键。
            const authorized = new Map(attachmentDocuments(turns, []).map(doc => [doc.id, doc]));
            const documents = project && input.documents?.map(file => {
                const doc = authorized.get(file.id);
                if (!current || !doc || doc.name !== file.name || doc.storageKey !== file.storageKey) throw Error("文档与当前节点会话不匹配，请重新添加附件。");
                return doc;
            });
            const delivery = project && canvas && conversation?.messageId && (pluginId === "cadcraft" || pluginId === "sketchup-viewer")
                ? artifactTools({ canvasId: canvas, pluginId, nodeId: conversation.nodeId, threadId: conversation.threadId }, conversation.messageId,
                    signal, turns.flatMap(t => t.artifacts ?? []), files => { agentContext.artifacts = files; }, () => stopped) : undefined;
            if (delivery) messages[0] = { role: "system", content: `${messages[0].content}\n${deliveryInstruction}` };
            if (project?.prompt) messages[0] = { role: "system", content: `${messages[0].content}\n${project.prompt}` };
            let started = false;
            const result = await runAgent({
                documents, currentDocuments: current && attachmentDocuments([current], []),
                resumeGoal: !!conversation?.resumeGoal && !!nodeRun && !nodeRun.delegated && !conversation.delegated && !!saved,
                recordContext: saved && !nodeRun?.delegated && input.history?.length ? JSON.stringify(input.history.map(({ role, content }) => ({ role, content }))) : undefined,
                binding, save, member: canvas ? `canvas:${canvas}` : undefined,
                pluginId, approvalId: parentRun?.key ?? nodeRun?.key, snapshotRun: nodeRun, referenceRun: project ? nodeRun : undefined, id: session?.sessionId ?? `plugin:${pluginId}:${crypto.randomUUID()}`,
                source: pluginId === "cadcraft" ? "CAD Agent" : pluginId === "sketchup-viewer" ? "SketchUp Agent" : pluginId,
            }, {
                capability: "text", config: call, messages, tools: { ...tools, ...project?.tools, ...delivery?.tools }, signal,
                contextTokens: input.context?.tokens,
                compactContext: input.compactContext,
                canSearchWeb: () => !stopped,
                onWebSearch: input.onWebSearch,
                onAgentStepStart: () => { started = true; },
                onAgentEvent: event => {
                    if (signal.aborted) return;
                    if (event.type === "start-step") input.onProgress?.({ type: "step" });
                    if (event.type === "text-delta") input.onProgress?.({ type: "text", text: event.text, phase: event.phase });
                    if ("toolName" in event && !temporaryTool(event.toolName)) {
                        const failed = event.type === "tool-error" || (event.type === "tool-result" && (event.output as { ok?: boolean } | null)?.ok === false);
                        input.onProgress?.({ type: "tool", id: event.toolCallId, name: event.toolName,
                            status: event.type === "tool-call" ? "running" : failed ? "failed" : "done" });
                    }
                    if (event.type !== "finish-step") return;
                    const { inputTokens, outputTokens, inputTokenDetails, outputTokenDetails } = event.usage;
                    stepUsages.push({ inputTokens, outputTokens, cacheReadTokens: inputTokenDetails.cacheReadTokens, reasoningTokens: outputTokenDetails.reasoningTokens });
                    const { outputTokensPerSecond, timeToFirstOutputMs, responseTimeMs } = event.performance;
                    if (outputTokens !== undefined && timeToFirstOutputMs !== undefined && responseTimeMs > timeToFirstOutputMs
                        && outputTokensPerSecond !== undefined && Number.isFinite(outputTokensPerSecond)) {
                        agentContext.outputTokensPerSecond = outputTokensPerSecond;
                    } else delete agentContext.outputTokensPerSecond;
                    if (input.context && inputTokens !== undefined && outputTokens !== undefined) agentContext.contextTokens = inputTokens + outputTokens;
                    else delete agentContext.contextTokens;
                },
                onNativeCompacted: () => {
                    agentContext.compaction = { summary: "Codex 已压缩上下文", keptTurns: 0 };
                },
                onAgentContextCompacted: (input.context || input.compactContext) ? compacted => {
                    const summary = compacted[1]?.content;
                    if (typeof summary !== "string") return;
                    delete agentContext.contextTokens;
                    agentContext.compaction = { summary, keptTurns: compacted.filter(message => message.role === "user").length };
                } : undefined,
                onDelta: input.onDelta,
                stopAfterTool: () => stopped,
                stopWhen: () => stopped,
            });
            if (input.compactContext && agentContext.compaction) return { text: "", ...agentContext };
            if (!started || typeof result !== "object" || typeof result?.text !== "string" || !Array.isArray(result.messages)) {
                throw new PluginError("PLUGIN_AGENT_TOOLS_UNSUPPORTED");
            }
            const usage = native ? stepUsages.at(-1) : getAgentUsage(stepUsages);
            if (usage && Object.values(usage).some(value => value !== undefined)) agentContext.usage = usage;
            return { text: result.text, ...(result.finalText !== undefined && { finalText: result.finalText }), ...agentContext };
        } catch (error) {
            signal.throwIfAborted();
            if (APICallError.isInstance(error) && /tools?|function.call/i.test(error.message) && /unsupported|not support|not allowed|不支持/i.test(error.message)) {
                throw new PluginError("PLUGIN_AGENT_TOOLS_UNSUPPORTED", { cause: error });
            }
            throw error;
        } finally {
            project?.endRun();
        }
    },
    listModels({ capability }, { signal }) {
        signal.throwIfAborted();
        const config = useConfigStore.getState().config;
        return selectableModelsByCapability(config, capability).map(value => ({ value, label: modelOptionLabel(config, value) }));
    },
    defaultModel({ capability }, { signal }) {
        signal.throwIfAborted();
        return buildGenerationConfig(useConfigStore.getState().config, undefined, capability).model;
    },
};
