import { documentMime, messageDocuments } from "@infinite-canvas/shared/agent-document";
import { refreshNativePreview, saveNativeNode } from "@workbench/services/create/native-node";
import { toolLabels } from "@workbench/lib/agent/tool-labels";
import { nativeFileTools } from "./native-file-tools";
import { bindNativeFile } from "@workbench/services/create/native-file";
import { sketchupPrompt, startSketchupRound } from "./sketchup-tools";
import { roundSelection, visibleMessages } from "@workbench/services/agent/branch";
import { nativeNodePaused } from "@workbench/lib/canvas/node-agents";
import { nativeFileMode, nativeFilePrompt, proposalMode, type CodexSessionMode } from "@infinite-canvas/shared/agent-runtime";
import { toast } from "sonner";
import { prepareReferences, referenceScope } from "@workbench/services/agent/references";
import { artifactTools, deliveryInstruction, saveArtifact } from "@workbench/services/agent/artifacts";
import { bindingFor, sessionModel } from "@workbench/stores/use-agent-engine";
import { engines, runAgent } from "@workbench/services/agent/runtime";
import { LocalAgentError } from "@workbench/services/agent/local";
import { projectContext } from "@workbench/lib/agent/project-tools";
import { persistentMessages, persistentToolInput, temporaryTool } from "@workbench/services/api/agent-context";
import { generationDefaults, generationSystemPrompt } from "@workbench/features/llmroam/system-channel";
import { useCallback, useEffect, useState } from "react";
import { stopAgentRun, isAgentVisible, agentRun, createKey, startAgentRun, useAgentRuns } from "@workbench/stores/use-agent-runs";
import { cadPrompt, cadSupportTools, startCadRound } from "./cad-tools";
import { nanoid } from "nanoid";
import { useConfigStore, channelWrites, getModelConfigIssue, resolveModelRequestConfig, type AiConfig } from "@workbench/stores/use-config-store";
import { callScriptsReady } from "@workbench/stores/use-call-script-store";
import { createNodeAgentProgress, type AgentTokenUsage, type NodeAgentRun, type NodeAgentResult, type AgentAttachment, formatAttachmentContext } from "@infinite-canvas/plugin-sdk";
import { toModelError } from "@infinite-canvas/model-runtime/execute";
import type { FilePart, ModelMessage } from "ai";
import type { ReferenceImage } from "@workbench/types/image";
import { useThreads, agentTitle, readAgentThreads, saveAgentThread, type CameraExport, type CreateAgentItem, type CreateAgentThread } from "@workbench/services/create/agent-logs";
import { blobToDataUrl, imageBlobDimensions, readImageBlob } from "@workbench/services/image-storage";
import type { CreateLog } from "@workbench/services/create/logs";
import { createAgentSystemPrompt, createCreateAgentTools, isGenerationConfirmation, projectImagePrompt } from "./create-agent-tools";
import { automaticGeneration } from "./agent-generation";
import type { CreateGeneration } from "./use-create-generation";
import { collectCreateAgentImages, referenceSource } from "./create-agent-images";

type SendOptions = { pendingFile?: CreateAgentThread["pendingFile"]; accepted?(): void; references: ReferenceImage[]; logs: CreateLog[]; model?: string };
type RunOptions = SendOptions & { mentionDraft?: string; queued?: import("@workbench/stores/use-agent-queue").Queued; saved?(): Promise<void>; resumeGoal?: boolean; goalResult?: string; interaction?: CodexSessionMode; visible?: boolean; notice?: string };

function sessionPrompt(thread: CreateAgentThread) {
    const mode = nativeFileMode(thread);
    if (!mode) return createAgentSystemPrompt();
    const file = thread.cad ?? thread.sketchup;
    const instruction = file ? `${file.origin ? "画布节点已指定" : "本对话已绑定"}工作副本，只操作此文件，不得新建或切换文件。` : "";
    const image = thread.sketchupSaved?.pendingImage;
    const recovery = image ? `\n以下场景已保存，若要恢复交付仅调用 sketchup_get_viewport_screenshot，参数数据：${JSON.stringify(image)}。不要重复写入场景。` : "";
    return `${mode === "cad" ? cadPrompt : sketchupPrompt}\n${nativeFilePrompt}${instruction}${recovery}`;
}

function usageOf(usage: { inputTokens?: number; outputTokens?: number; outputTokenDetails?: { reasoningTokens?: number }; inputTokenDetails?: { cacheReadTokens?: number } }): AgentTokenUsage {
    return {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        reasoningTokens: usage.outputTokenDetails?.reasoningTokens,
        cacheReadTokens: usage.inputTokenDetails?.cacheReadTokens,
    };
}

function safeOutput(output: unknown) {
    try {
        const text = JSON.stringify(output);
        return text.length > 24000 ? `${text.slice(0, 24000)}…` : text;
    } catch {
        return String(output);
    }
}

/**
 * 创作页 Agent 会话：复用文本模型的工具循环，生成结果继续写入普通创作记录。
 */
const writes = new Map<string, Promise<unknown>>();
function commit(thread: CreateAgentThread, persist: boolean) {
    useThreads.setState(state => ({ threads: [thread, ...state.threads.filter(item => item.id !== thread.id)] }));
    if (!persist) return;
    const write = (writes.get(thread.id) ?? Promise.resolve()).catch(() => {}).then(() => saveAgentThread(thread));
    writes.set(thread.id, write);
    void write.catch(error => console.error("[create-agent] save thread", error)).finally(() => {
        if (writes.get(thread.id) === write) writes.delete(thread.id);
    });
    return write;
}

type Delegation = { intent?: import("@workbench/services/create/native-lease").NativeIntent; resume?: boolean; threadId?: string; attachments: AgentAttachment[]; signal: AbortSignal; approvalId?: string; report?: Parameters<NodeAgentRun>[3] };

export async function runCreateTurn(sessionId: string, prompt: string, options: RunOptions,
    delegate?: Delegation, config = useConfigStore.getState().config, openConfigDialog?: (prompt?: boolean) => void, generation?: CreateGeneration): Promise<NodeAgentResult | undefined> {
        const documents = [...options.references.flatMap(ref => ref.document ?? []), ...(delegate?.attachments ?? []).flatMap(file =>
            file.storageKey && documentMime(file.name) ? [{ ...file, storageKey: file.storageKey }] : [])];
        options = { ...options, references: options.references.filter(item => !item.document) };
        const text = (prompt.trim() || (documents.length ? "请查看本轮文档附件。" : options.references.length ? "请查看参考图片。" : "")) + (delegate ? formatAttachmentContext("节点与上游附件（工程原件仅在本机，不能把预览当作原件）", delegate.attachments) : "");
        if ((!text && !(options.queued && options.references.length)) || agentRun(createKey(sessionId))) return;
        const current = useThreads.getState().threads.find((item) => item.id === sessionId);
        const origin = current?.cad?.origin ?? current?.sketchup?.origin ?? current?.pendingOrigin;
        if (origin && nativeNodePaused(origin.canvasId, origin.nodeId)) return { status: "paused", summary: "原画布节点已移除，待发送消息已暂停。" };
        const interaction = current?.binding?.engineId === "codex" ? current.binding.interaction : undefined;
        if (delegate && (!current || !nativeFileMode(current) || interaction && interaction.mode !== "none")) {
            return { status: "failed", summary: "请先核实工作副本或结束创作会话中的计划和目标。" };
        }
        if (options.resumeGoal && interaction?.mode === "goal" && interaction.waitingIds?.length) {
            const notes = interaction.waitingIds.map(id => {
                const card = current?.items.find(item => item.id === id);
                return card?.role === "tool" ? card.resultNote : undefined;
            });
            if (notes.some(note => !note)) { toast.info("请先处理目标中的生成卡片。"); return; }
            options = { ...options, goalResult: notes.join("\n") };
        }
        const entry: CreateAgentItem = options.visible === false
            ? { id: nanoid(), role: "notice", text: options.notice || "继续执行后续步骤。", createdAt: Date.now() }
            : { id: options.queued?.id ?? nanoid(), role: "user", text, mentionDraft: options.mentionDraft, createdAt: Date.now(), references: options.references, documents };
        entry.round = { startedAt: entry.createdAt };
        const items = [...(current?.items ?? []), entry];
        const message: ModelMessage = { role: "user", content: text };
        const messages = [...(current?.messages ?? []), message];
        const now = Date.now();
        const choice = options.queued?.selection;
        const sessionBinding = choice?.engine === "system" ? { engineId: "system" as const, textModel: choice.textModel } : bindingFor(current);
        const thread: CreateAgentThread = {
            pendingOrigin: current?.pendingOrigin, pendingFile: current ? current.pendingFile : options.pendingFile,
            origin: current?.origin, sketchup: current?.sketchup, sketchupSaved: current?.sketchupSaved, cad: current?.cad, cadSaved: current?.cadSaved,
            id: sessionId, binding: sessionBinding.engineId === "codex" ? {
                ...sessionBinding, model: options.model ?? sessionBinding.model, effort: choice?.engine === "codex" ? choice.effort : sessionBinding.effort,
                interaction: choice?.engine === "codex" ? { mode: choice.mode === "plan" || choice.mode === "goal" ? choice.mode : "none" } : current ? sessionBinding.interaction : options.interaction,
            } : sessionBinding,
            title: current?.title || agentTitle(text),
            createdAt: current?.createdAt ?? now,
            updatedAt: now,
            items,
            messages,
            contextTokens: current?.contextTokens,
        };
        const fileMode = nativeFileMode(thread);
        let latest = thread;
        const update = (nextItems: CreateAgentItem[], nextMessages = latest.messages) => {
            latest = { ...latest, items: nextItems, messages: nextMessages, updatedAt: Date.now() };
            commit(latest, false);
        };
        delegate?.signal.throwIfAborted();
        const run = startAgentRun({ threadId: sessionId, delegated: !!delegate }, thread.title, undefined, delegate?.approvalId);
        const cancel = () => run.controller.abort();
        delegate?.signal.addEventListener("abort", cancel, { once: true });
        const approvalId = delegate?.approvalId ?? run.key;
        let delivered: string | undefined, previewWarning: string | undefined;
        let deliveryFailed = false;
        run.saveSupplements = async () => {
            latest = { ...latest, items: latest.items.map(item => item.id === entry.id && item.round
                ? { ...item, round: { ...item.round, roundId: run.roundId, supplements: run.supplements } } : item) };
            await commit(latest, true);
        };
        run.roundId = entry.role === "user" ? entry.id : current?.items.findLast(item => item.role === "user")?.id;
        const { controller } = run;
        let failed = false;
        const { signal } = controller;
        if (!delegate && entry.role === "user" && !await prepareReferences(run, text, { ...referenceScope(sessionBinding), sketchup: fileMode === "sketchup", cad: fileMode === "cad" })) {
            run.finish("已停止");
            return;
        }
        if (thread.binding?.engineId === "codex" && proposalMode(thread.binding.interaction) === "goal") run.acceptDraft = options.accepted;
        else options.accepted?.();
        const progress = delegate && createNodeAgentProgress(toolLabels, signal, now, () => {}, delegate.report);
        const traceIds = new Map<string, number>();
        const waitingIds: string[] = [];
        const toolItemIds = new Map<string, string>();
        let assistantId = "";
        let nativeRound: ReturnType<typeof startCadRound> | ReturnType<typeof startSketchupRound> | undefined;

        try {
            await Promise.all([commit(thread, true), callScriptsReady, channelWrites.flush()]);
            await options.saved?.();
            signal.throwIfAborted();
            const binding = bindingFor(thread);
            const model = sessionModel(binding, config.textModel);
            const agentConfig = generationDefaults(choice ? useConfigStore.getState().config : config, model, "text");
            if (!engines[binding.engineId].capabilities.nativeSession && getModelConfigIssue(agentConfig, model)) {
                if (isAgentVisible(run.key)) openConfigDialog?.(true);
                throw new Error("TEXT_CONFIG_MISSING");
            }
            const requestConfig = engines[binding.engineId].capabilities.nativeSession ? undefined : resolveModelRequestConfig(agentConfig, model);
            if (requestConfig && choice?.engine === "system") requestConfig.agentSettings = choice.settings;
            if (requestConfig) requestConfig.reasoningEffort = requestConfig.agentSettings?.reasoningEffort ?? agentConfig.reasoningEffort;
            const images = collectCreateAgentImages(sessionId, items, options.logs);
            const attachments = new Map<string, { name: string; part: FilePart }>();
            const loadImage = async (reference: ReferenceImage, imageSignal = signal) => {
                const source = referenceSource(reference);
                if (!source) return null;
                try {
                    const blob = await readImageBlob(reference.storageKey, reference.url || reference.dataUrl, { signal: imageSignal });
                    const data = new Uint8Array(await blob.arrayBuffer());
                    imageSignal.throwIfAborted();
                    const part: FilePart = { type: "file", data, mediaType: blob.type.startsWith("image/") ? blob.type : reference.type || "image/*" };
                    return { name: reference.name, part };
                } catch {
                    imageSignal.throwIfAborted();
                    return null;
                }
            };
            const missing: string[] = [];
            const defaultImages: string[] = [];
            if (entry.role === "user") {
                const loaded = await Promise.all(options.references.map((reference) => loadImage(reference)));
                options.references.forEach((reference, index) => {
                    const image = images.find((image) => referenceSource(image.reference) === referenceSource(reference));
                    defaultImages.push(image?.reference.id ?? reference.id);
                    const attachment = loaded[index];
                    if (image && attachment) attachments.set(image.reference.id, { ...attachment, name: `图片${index + 1} · ${attachment.name}` });
                    else missing.push(reference.name);
                });
                if (missing.length) {
                    const notice: CreateAgentItem = { id: nanoid(), role: "notice", text: `部分参考图无法读取：${missing.join("、")}。请重新添加或换图。`, createdAt: Date.now() };
                    update([...latest.items, notice]);
                }
            }
            const project = await projectContext(`session:${sessionId}`, { agent: "创作 Agent", sessionId }, entry.role === "user" ? text : "", signal);
            const delivery = artifactTools({ threadId: sessionId }, entry.id, signal, items.flatMap(item => item.artifacts ?? []), artifacts => {
                update(latest.items.map(item => item.id === entry.id ? { ...item, artifacts } : item));
                commit(latest, true);
            });
            const autoGenerate = !fileMode && generation && await run.permission === "full"
                ? automaticGeneration(generation, config, sessionId, signal, images, async (callId, log, references, input) => {
                    // 工具执行可能早于流式 tool-call 到达。先持久化唯一的卡片和记录 ID，再允许提交。
                    let id = toolItemIds.get(callId);
                    if (!id) {
                        id = nanoid();
                        toolItemIds.set(callId, id);
                        update([...latest.items, { id, role: "tool", toolName: `generate_${log.kind}`, input: persistentToolInput(`generate_${log.kind}`, input) ?? {}, status: "running", createdAt: Date.now() }]);
                    }
                    update(latest.items.map(item => item.id === id && item.role === "tool"
                        ? { ...item, references, logId: log.id, status: "generating" } : item));
                    await commit(latest, true);
                }) : undefined;
            const creation = createCreateAgentTools(images, async (reference, abortSignal) => {
                if (attachments.has(reference.id)) return true;
                const attachment = await loadImage(reference, abortSignal);
                if (!attachment) return false;
                signal.throwIfAborted();
                project.current?.();
                attachments.set(reference.id, attachment);
                return true;
            }, autoGenerate ? defaultImages : [...attachments.keys()], sessionId, project.current, delivery.get, autoGenerate);
            if (binding.engineId === "codex") {
                // 本轮附图已随用户消息发送。只有查看工具需要向模型补交指定图片。
                const supplied = new Set(attachments.keys());
                for (const [name, key] of [["view_session_image", "imageId"], ["view_project_image", "assetId"]] as const) {
                    const tool = creation.tools[name];
                    if (!tool) continue;
                    tool.toModelOutput = async ({ input, output }: { input: unknown; output: unknown }) => {
                        const id = (input as Record<string, string>)[key];
                        const part = attachments.get(id)?.part;
                        const receipt = { type: "json" as const, value: output as never };
                        if (!(output as { ok: boolean }).ok || supplied.has(id) || !(part?.data instanceof Uint8Array)) return receipt;
                        const url = await blobToDataUrl(new Blob([new Uint8Array(part.data)], { type: part.mediaType }));
                        if (supplied.has(id)) return receipt;
                        supplied.add(id);
                        return { type: "content" as const, value: [{ type: "file" as const, mediaType: part.mediaType, data: { type: "data" as const, data: url.slice(url.indexOf(",") + 1) } }] };
                    };
                }
            }
            if (fileMode) {
                const connection = await nativeFileTools(run, thread, async opened => {
                    latest = bindNativeFile(latest, opened);
                    await commit(latest, true);
                }, delegate?.intent);
                const saved = async (bytes?: number, pendingImage?: CameraExport) => {
                    delivered = undefined;
                    const key = fileMode === "cad" ? "cadSaved" : "sketchupSaved";
                    const savedAt = Date.now();
                    latest = { ...latest, [key]: bytes ? { bytes, at: savedAt, pendingImage, pendingDelivery: !!connection.current?.file.origin } : undefined };
                    await commit(latest, true);
                    if (!bytes || !connection.current?.file.origin) return;
                    try {
                        const warning = await saveNativeNode(fileMode, connection.current, signal);
                        latest = { ...latest, [key]: { bytes, at: savedAt, pendingImage } };
                        await commit(latest, true);
                        delivered = connection.current.file.name;
                        previewWarning = warning;
                        if (warning) update([...latest.items, { id: nanoid(), role: "notice", text: warning, createdAt: Date.now() }]);
                    } catch {
                        signal.throwIfAborted();
                        deliveryFailed = true;
                        throw Object.assign(new LocalAgentError("工作副本已保存，但画布工程附件写入失败。继续委派时仅重试交付。"), { code: "delivery" });
                    }
                };
                nativeRound = fileMode === "cad" ? startCadRound(run, connection, saved, approvalId) : startSketchupRound(run, connection, saved, async (png, name, scene) => {
                    const source = connection.current;
                    const data = Uint8Array.from(atob(png), c => c.charCodeAt(0));
                    if (name) {
                        const file = new File([data], name, { type: "image/png" });
                        await imageBlobDimensions(file, signal);
                        const scope = source?.file.origin
                            ? { ...source.file.origin, pluginId: "sketchup" as const, threadId: delegate?.threadId ?? sessionId }
                            : { threadId: sessionId };
                        delivery.accept([await saveArtifact(scope, entry.id, file, "preview")]);
                    }
                    if (source?.file.origin) await refreshNativePreview("sketchup", source, signal, png);
                    if (name) {
                        const receipt = latest.sketchupSaved;
                        if (receipt?.pendingImage && receipt.pendingImage.scene_name === scene && receipt.pendingImage.export_name === name) {
                            latest = { ...latest, sketchupSaved: { ...receipt, pendingImage: undefined } };
                            await commit(latest, true);
                        }
                        return;
                    }
                    attachments.set("sketchup-viewport", { name: "SketchUp 当前视口", part: { type: "file", mediaType: "image/png", data } });
                }, approvalId, binding.engineId === "codex");
                const pending = current?.sketchupSaved?.pendingImage;
                if (delegate?.resume && pending && "redeliver" in nativeRound) {
                    deliveryFailed = true;
                    await nativeRound.redeliver(pending);
                    const summary = `已补交 ${pending.export_name}，未重复修改场景。`;
                    update([...latest.items, { id: nanoid(), role: "assistant", status: "done", text: summary, createdAt: Date.now() }]);
                    return { status: "answered", summary, artifacts: latest.items.find(item => item.id === entry.id)?.artifacts };
                }
            }
            const result = await runAgent({
                resumeGoal: options.resumeGoal, goalResult: options.goalResult,
                documents: items.flatMap(messageDocuments), currentDocuments: entry.documents ?? [],
                binding, recordContext: current?.origin?.kind === "record" ? JSON.stringify(visibleMessages(current.items)) : undefined, id: sessionId, approvalId, referenceRun: run, snapshotRun: delegate && run,
                source: delegate && (fileMode === "cad" ? "AutoCAD" : "SketchUp"), member: `session:${sessionId}`,
                save: async binding => { latest = { ...latest, binding }; await commit(latest, true); },
            }, {
                capability: "text",
                config: requestConfig,
                tools: nativeRound ? {
                    ...project.tools, ...nativeRound.tools,
                    ...Object.fromEntries(Object.entries(creation.tools).filter(([name]) => cadSupportTools.includes(name))),
                } : { ...project.tools, ...creation.tools, ...delivery.tools },
                // Chat Completions 工具响应会转换为文字。图片放在当轮用户消息里，原件不写入消息历史。
                mapAgentStepMessages: (messages, includeAttachments) => {
                    const preview = nativeRound && "preview" in nativeRound ? nativeRound.preview : undefined;
                    // Agent Loop feeds the previous prepared messages back into the next step.
                    // Rebuild even without references so a confirmed or skipped shot disappears.
                    if (fileMode !== "sketchup" && !attachments.size && !missing.length) return messages;
                    const index = messages.findLastIndex((entry) => entry.role === "user");
                    if (index < 0) return messages;
                    const content = [{ type: "text" as const, text }];
                    if (includeAttachments && missing.length) content.push({ type: "text", text: `以下参考图没有读到原件：${missing.join("、")}。` });
                    return messages.map((entry, at) => at !== index ? entry : {
                        role: "user", content: includeAttachments ? [...content, ...[...attachments.entries()].filter(([id]) => !preview || id !== "sketchup-viewport").flatMap(([id, { name, part }]) => [
                            { type: "text" as const, text: `参考图片 ${name}（ID: ${id}）` }, part,
                        ]), ...preview ? [
                            { type: "text" as const, text: "当前 SketchUp 试拍（不是参考图），请看图后决定，底部为候选 ID：" },
                            { type: "file" as const, mediaType: "image/png", data: Uint8Array.from(atob(preview), c => c.charCodeAt(0)) },
                        ] : []] : text,
                    });
                },
                stopAfterTool: nativeRound ? value => Boolean((value as { stop?: boolean })?.stop) : isGenerationConfirmation,
                stopWhen: ({ steps }) => steps.at(-1)?.toolResults.some(({ output }) => nativeRound ? Boolean((output as { stop?: boolean })?.stop) : isGenerationConfirmation(output)) ?? false,
                messages: [{ role: "system", content: (nativeRound ? [sessionPrompt(thread), project.prompt] : [createAgentSystemPrompt(!!autoGenerate), deliveryInstruction, project.current && projectImagePrompt, generationSystemPrompt(agentConfig, model, "text"), project.prompt]).filter(Boolean).join("\n\n") }, ...messages],
                contextTokens: latest.contextTokens,
                signal,
                onAgentCompacting: (compacting) => run.update({ compacting }),
                onAgentContextCompacted: (compactedMessages, usage) => {
                    latest = {
                        ...latest,
                        messages: persistentMessages(compactedMessages.slice(1)),
                        contextTokens: undefined,
                        updatedAt: Date.now(),
                        items: [...latest.items, { id: nanoid(), role: "notice", text: "已压缩较早的对话，保留最近两轮原文。", usage: usageOf(usage), createdAt: Date.now() }],
                    };
                    commit(latest, true);
                },
                onAgentEvent: (event) => {
                    if (signal.aborted) return;
                    if (event.type === "start-step") progress?.onProgress({ type: "step" });
                    if (event.type === "text-delta") progress?.onProgress({ type: "text", text: event.text, phase: event.phase });
                    if (progress && (event.type === "tool-call" || event.type === "tool-result" || event.type === "tool-error")) {
                        const id = traceIds.get(event.toolCallId) ?? traceIds.size;
                        traceIds.set(event.toolCallId, id);
                        const error = event.type === "tool-error" || event.type === "tool-result" && (event.output as { ok?: boolean })?.ok === false;
                        progress.onTool({ id, name: event.toolName, input: {}, status: event.type === "tool-call" ? "running" : error ? "failed" : "done" });
                    }
                    if ("toolName" in event && event.toolName === "send_images") {
                        if (event.type !== "tool-result") return;
                        const result = event.output;
                        if (!result || typeof result !== "object" || !("imageIds" in result) || !Array.isArray(result.imageIds)) return;
                        const sent = result.imageIds.flatMap(id => creation.references.get(id) ?? []);
                        update(latest.items.map(item => {
                            if (item.id !== assistantId || item.role !== "assistant") return item;
                            const images = [...(item.references ?? []), ...sent];
                            return { ...item, references: [...new Map(images.map(ref => [referenceSource(ref), ref])).values()] };
                        }));
                        commit(latest, true);
                        return;
                    }
                    if ("toolName" in event && typeof event.toolName === "string" && temporaryTool(event.toolName)) return;
                    if (event.type === "questions-answered") {
                        update([...latest.items, { id: nanoid(), role: "notice", text: "", questions: event.record, createdAt: Date.now() }]);
                        commit(latest, true);
                    } else if (event.type === "start-step") {
                        assistantId = nanoid();
                        update([...latest.items.map(item => item.role === "assistant" && item.status === "running" ? { ...item, status: "done" as const } : item), { id: assistantId, role: "assistant", text: "", status: "running", createdAt: Date.now() }]);
                    } else if (event.type === "text-delta") {
                        update(latest.items.map((item) => item.id === assistantId && item.role === "assistant" ? { ...item, text: item.text + event.text, phase: event.phase } : item));
                    } else if (event.type === "tool-call") {
                        if (toolItemIds.has(event.toolCallId)) return;
                        // 每次 update_plan 都在当前时间线位置新增一张规划卡片，不回头改写之前的计划。
                        const id = nanoid();
                        toolItemIds.set(event.toolCallId, id);
                        update([...latest.items, { id, role: "tool", toolName: event.toolName, input: persistentToolInput(event.toolName, event.input) ?? {}, status: "running", createdAt: Date.now() }]);
                        commit(latest, true);
                    } else if (event.type === "tool-result") {
                        const id = toolItemIds.get(event.toolCallId);
                        if (!id) return;
                        const output = event.output;
                        const failed = output && typeof output === "object" && "ok" in output && output.ok === false;
                        const generationError = event.toolName.startsWith("generate_") && failed && typeof output === "object" && output && "error" in output && typeof output.error === "string" ? output.error : undefined;
                        const waiting = isGenerationConfirmation(output);
                        const goalCard = waiting && !!run.pauseGoal;
                        if (goalCard) waitingIds.push(id);
                        const references = waiting ? output.referenceIds?.flatMap((referenceId) => {
                            const reference = creation.references.get(referenceId);
                            return reference ? [reference] : [];
                        }) : undefined;
                        update(latest.items.map((item) => item.id === id && item.role === "tool"
                            ? { ...item, goalCard, status: failed ? "failed" : waiting ? "waiting" : "done", references: references ?? item.references, resultNote: generationError, output: safeOutput(output) }
                            : item));
                        commit(latest, true);
                    } else if (event.type === "tool-error") {
                        const id = toolItemIds.get(event.toolCallId);
                        if (!id) return;
                        update(latest.items.map((item) => item.id === id && item.role === "tool" ? { ...item, status: "failed", output: "工具没有完成，请稍后重试。" } : item));
                        commit(latest, true);
                    } else if (event.type === "finish-step") {
                        const usage = usageOf(event.usage);
                        latest = {
                            ...latest,
                            contextTokens: event.usage.inputTokens !== undefined && event.usage.outputTokens !== undefined ? event.usage.inputTokens + event.usage.outputTokens : latest.contextTokens,
                        };
                        update(latest.items.map((item) => item.id === assistantId && item.role === "assistant" ? { ...item, phase: event.proposal ?? item.phase, status: "done", usage } : item));
                        commit(latest, true);
                    }
                },
                onAgentStepEnd: (step) => {
                    latest = { ...latest, messages: [...latest.messages, ...persistentMessages(step.response.messages)], updatedAt: Date.now() };
                    commit(latest, true);
                },
            });
            if (typeof result === "string" || !result.messages) throw new Error("TEXT_TOOLS_UNSUPPORTED");
            signal.throwIfAborted();
            const incomplete = await nativeRound?.finish();
            if (incomplete || nativeRound && (latest.sketchupSaved?.pendingImage || latest.sketchupSaved?.pendingDelivery || latest.cadSaved?.pendingDelivery)) {
                failed = true;
                deliveryFailed = !!(latest.sketchupSaved?.pendingImage || latest.sketchupSaved?.pendingDelivery || latest.cadSaved?.pendingDelivery);
                update([...latest.items, { id: nanoid(), role: "error", text: incomplete || "工程已保存，附件尚未交付。", createdAt: Date.now() }]);
            } else if (nativeRound && run.outcome === "failed") run.outcome = undefined;
            if (nativeRound && "skipped" in nativeRound && nativeRound.skipped.length) {
                const skipped = `未交付机位：${nativeRound.skipped.join("；")}`;
                update([...latest.items, { id: nanoid(), role: "notice", text: skipped, createdAt: Date.now() }]);
                previewWarning = [previewWarning, skipped].filter(Boolean).join(" · ");
            }
            const lastUser = latest.items.findLastIndex((item) => item.role === "user");
            const responded = latest.items.slice(lastUser + 1).some((item) => item.role === "tool" || item.role === "assistant" && (item.text.trim() || item.references?.length));
            if (!responded) {
                failed = true;
                latest = { ...latest, items: [...latest.items, { id: nanoid(), role: "error", text: "模型本次没有返回内容，请重试或更换文本模型。", createdAt: Date.now() }] };
                commit(latest, true);
            }
        } catch (error) {
            failed = true;
            const aborted = signal.aborted;
            const modelError = toModelError(error);
            if (latest.sketchupSaved?.pendingImage) deliveryFailed = true;
            const message = aborted && fileMode === "sketchup" ? "已停止。请在 SketchUp 核实已发送的操作，不会自动重试。" : aborted && fileMode === "cad" ? "已停止。已发送的操作可能已执行，请在 AutoCAD 核实副本。" : aborted ? "已停止本次 Agent 运行，已完成的生成保留在记录中。"
                : nativeRound && "preview" in nativeRound && nativeRound.preview && !(error instanceof LocalAgentError) ? `试拍图尚未确认，请核对模型是否支持图片输入和当前连接。${modelError instanceof Error ? modelError.message : ""}`
                : error instanceof Error && error.message === "TEXT_TOOLS_UNSUPPORTED" ? "当前调用方式不支持工具调用，请在渠道设置中选择支持工具调用的文本模型或调用方式。"
                    : error instanceof Error && error.message === "TEXT_CONFIG_MISSING" ? "请先在渠道设置中选择可用的文本模型。"
                        : error instanceof Error && error.message === "CHAT_COMPACTION_FAILED" ? "上下文压缩没有完成，本次运行已停止。可稍后重试，或新建对话继续。"
                            : error instanceof Error && error.message === "CHAT_CONTEXT_TOO_RECENT" ? "最近两轮内容需要保留，目前没有更早的内容可以压缩，请新建对话后继续。"
                                : error instanceof LocalAgentError ? error.message : modelError instanceof Error ? modelError.message : "本次 Agent 运行没有完成，请检查模型与渠道设置后重试。";
            const nextItems = latest.items.map((item) => (item.role === "assistant" || item.role === "tool") && (item.status === "running" || item.status === "generating") ? { ...item, status: "failed" as const } : item);
            latest = { ...latest, items: [...nextItems, { id: nanoid(), role: "error", text: message, createdAt: Date.now() }] };
            commit(latest, true);
        } finally {
            nativeRound?.close();
            const waiting = latest.items.slice(items.length).some(item => item.role === "tool" && item.status === "waiting");
            if (waitingIds.length && !failed && !signal.aborted && latest.binding?.engineId === "codex" && latest.binding.interaction?.mode === "goal") {
                latest = { ...latest, binding: { ...latest.binding, interaction: { ...latest.binding.interaction, status: "waiting", waitingIds } } };
                run.goalOutcome = "待确认";
            }
            const round = { selection: roundSelection(thread.binding!, sessionModel(sessionBinding, config.textModel)),
                messageEnd: sessionBinding.engineId === "system" ? latest.messages.length : undefined, roundId: run.roundId, lastItemId: latest.items.at(-1)?.id, supplements: run.supplements, startedAt: entry.createdAt, endedAt: Date.now(),
                outcome: signal.aborted ? "stopped" : failed ? "failed" : waiting || run.goalOutcome ? "paused" : "done" } as const;
            latest = { ...latest, items: latest.items.map(item => item.id === entry.id ? { ...item, round } : item) };
            try { await commit(latest, true); } catch { failed = true; }
            delegate?.signal.removeEventListener("abort", cancel);
            progress?.finish(failed && !signal.aborted ? "failed" : round.outcome);
            run.finish(failed ? "失败" : waiting ? "待确认" : "已完成");
        }
        if (delegate) {
            const reply = latest.items.slice(items.length).findLast(item => item.role === "error" || (item.role === "assistant" && item.text.trim()));
            const summary = reply && "text" in reply ? reply.text : "";
            const artifacts = latest.items.find(item => item.id === entry.id)?.artifacts;
            // A later camera failure must not hide files already delivered in this turn.
            if (failed || signal.aborted) return { status: deliveryFailed ? "save_failed" : "failed", artifacts, summary: summary || "本轮未完成，请核实工作副本。" };
            if (delivered) return { status: "saved", artifacts, fileName: delivered, summary: [summary || "工程文件已保存", previewWarning].filter(Boolean).join(" · ") };
            return { status: "answered", artifacts, summary: [summary || "本轮没有保存工程文件。", previewWarning].filter(Boolean).join(" · ") };
        }
}

export function useCreateAgent({ config, generation, openConfigDialog, activeSessionId }: {
    generation: CreateGeneration;
    activeSessionId: string;
    config: AiConfig;
    openConfigDialog: (shouldPromptContinue?: boolean) => void;
}) {
    const threads = useThreads(state => state.threads);
    const [historyState, setHistoryState] = useState<"loading" | "ready" | "failed">("loading");
    const key = createKey(activeSessionId);
    const running = useAgentRuns(state => state.runs[key]);
    const compacting = useAgentRuns(state => !!state.live[key]?.compacting);
    useEffect(() => {
        const controller = new AbortController();
        const before = useThreads.getState().threads;
        void readAgentThreads(controller.signal).then((loaded) => {
            if (controller.signal.aborted) return;
            const rows = new Map(loaded.map(thread => [thread.id, thread]));
            for (const thread of useThreads.getState().threads) {
                if (agentRun(createKey(thread.id)) || writes.has(thread.id) || !before.includes(thread)) rows.set(thread.id, thread);
            }
            useThreads.setState({ threads: [...rows.values()] });
            setHistoryState("ready");
        }).catch((error) => {
            if (controller.signal.aborted) return;
            console.error("[create-agent] read threads", error);
            setHistoryState("failed");
        });
        return () => controller.abort();
    }, []);

    const patchItem = useCallback((sessionId: string, itemId: string, updater: (item: CreateAgentItem) => CreateAgentItem) => {
        const current = useThreads.getState().threads.find((thread) => thread.id === sessionId);
        if (!current) return;
        return commit({ ...current, items: current.items.map((item) => item.id === itemId ? updater(item) : item), updatedAt: Date.now() }, true);
    }, [commit]);

    const send = useCallback(async (sessionId: string, prompt: string, options: RunOptions) => {
        await runCreateTurn(sessionId, prompt, options, undefined, config, openConfigDialog, generation);
    }, [config, openConfigDialog, generation]);

    // 用户确认生成后带着结果继续同一轮对话，让 Agent 接着执行规划里的下一步。
    const continueGeneration = useCallback((sessionId: string, itemId: string, note: string, options: SendOptions) => {
        const current = useThreads.getState().threads.find((thread) => thread.id === sessionId);
        if (!current || agentRun(createKey(sessionId))) return;
        const card = current.items.find(item => item.id === itemId);
        if (card?.role !== "tool") return;
        if (card.goalCard) {
            const goal = current.binding?.engineId === "codex" ? current.binding.interaction : undefined;
            if (goal?.mode !== "goal" || goal.status !== "waiting" || goal.editingGoal || !goal.waitingIds?.includes(itemId)) return;
            if (goal.waitingIds.some(id => current.items.some(item => item.id === id && item.role === "tool" && !item.resultNote))) return;
            return send(sessionId, note, { ...options, visible: false, resumeGoal: true, notice: "已收到生成结果，继续目标。" });
        }
        if (current.items.some(item => item.role === "tool" && (item.status === "waiting" || item.status === "generating"))) return;
        return send(sessionId, note, { ...options, visible: false, notice: "已处理生成卡片，继续执行后续步骤。" });
    }, [send]);

    const compact = async (thread: CreateAgentThread) => {
        if (agentRun(createKey(thread.id))) return;
        const run = startAgentRun({ threadId: thread.id }, thread.title);
        const { signal } = run.controller;
        let latest = thread;
        let completed = false;
        try {
            await Promise.all([callScriptsReady, channelWrites.flush()]);
            const binding = bindingFor(thread);
            const model = sessionModel(binding, config.textModel);
            const request = binding.engineId === "system" ? resolveModelRequestConfig(generationDefaults(config, model, "text"), model) : undefined;
            const finish = (text: string, messages = latest.messages, usage?: AgentTokenUsage) => {
                signal.throwIfAborted();
                const notice: CreateAgentItem = { id: nanoid(), role: "notice", text, usage, createdAt: Date.now() };
                latest = { ...latest, messages, contextTokens: undefined, updatedAt: Date.now(), items: [...latest.items, notice] };
                completed = true;
            };
            await runAgent({ binding, id: thread.id, member: `session:${thread.id}`, approvalId: run.key,
                save: async next => { latest = { ...latest, binding: next }; await commit(latest, true); },
            }, {
                capability: "text", signal, config: request, tools: {}, compactContext: true,
                messages: [{ role: "system", content: sessionPrompt(thread) }, ...thread.messages],
                onAgentCompacting: compacting => run.update({ compacting }),
                onAgentContextCompacted: (messages, usage) => finish("已压缩较早的对话，保留最近两轮原文。", persistentMessages(messages.slice(1)), usageOf(usage)),
                onNativeCompacted: () => finish("Codex 已压缩上下文。完整聊天记录仍可查看。"),
            });
            if (!completed) throw Error("CHAT_COMPACTION_FAILED");
            await commit(latest, true);
        } catch (error) {
            completed = false;
            if (!signal.aborted) toast.error(error instanceof Error && error.message === "CHAT_CONTEXT_TOO_RECENT" ? "最近两轮需要保留，目前没有更早的内容。" : "压缩上下文未完成，请稍后重试。");
        } finally { run.finish(completed ? "已完成" : "失败"); }
    };

    const stop = useCallback(() => void stopAgentRun(running), [running]);

    const setInteraction = (sessionId: string, interaction: CodexSessionMode) => {
        const current = useThreads.getState().threads.find(thread => thread.id === sessionId);
        if (current?.binding?.engineId === "codex") return commit({ ...current, binding: { ...current.binding, interaction } }, true);
    };

    const setModel = useCallback(async (sessionId: string, model: string) => {
        const current = useThreads.getState().threads.find(thread => thread.id === sessionId);
        if (agentRun(createKey(sessionId)) || !current || current.binding?.engineId !== "codex") return;
        const updated = { ...current, binding: { ...current.binding, model } };
        await commit(updated, true);
    }, [commit]);

    const setEffort = useCallback(async (sessionId: string, effort: string) => {
        const current = useThreads.getState().threads.find(thread => thread.id === sessionId);
        if (agentRun(createKey(sessionId)) || !current || current.binding?.engineId !== "codex") return;
        const updated = { ...current, binding: { ...current.binding, effort } };
        await commit(updated, true);
    }, [commit]);

    return {
        threads, ready: historyState !== "loading", historyError: historyState === "failed",
        running, compacting, compact, send, continueGeneration, stop, patchItem, setModel, setEffort, setInteraction,
    };
}
