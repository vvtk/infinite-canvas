import { toolDescriptions } from "./tool-descriptions";
import { useNodeAgentSession } from "@infinite-canvas/plugin-sdk/ui/node-agent-panel";
import { useNodeConversation, useNodeAgentThreads } from "@infinite-canvas/plugin-sdk/ui/node-agent-threads";
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { withConversation, type NodeDispatch, createNodeAgentProgress, agentCanvasAttachmentAccept, documentAccept, documentMime, uploadAgentDocument, attachmentDocuments, attachmentImageReferences, removeAgentReference, agentTextReferences, buildAgentPromptSources, formatAgentTextReferences, formatAttachmentContext, resolveAgentPrompt, getAgentReferenceNodes, agentDisplaySnapshot, getAgentUsage, historicalFileAttachments, savedAttachments, upstreamAttachments, type AgentAttachment, type AgentTextReference, type CanvasInlinePanel, type NodeAgentRun, type CanvasNodeContext, type RunTextAgentInput, type RunTextAgentResult } from "@infinite-canvas/plugin-sdk";
import { network as networkCapability } from "@infinite-canvas/plugin-sdk/builtin";
import { errorText } from "../editor/protocol";
import { savedCad } from "../nodes/drawing";
import { createEzdxfRuntime } from "./generate-dxf";
import { runCadTask, type CadFileSession, type CadTaskProgress, type CadTaskState } from "./task";
import { createMaterialLibrary } from "./material-library";
import { toolLabels, traceCadTools } from "./tool-trace";
import type { Turn, ThreadContext } from "./use-cad-history";

import { readCadAttachments, snapshotAttachments } from "./attachments";

export function useCadAgent(ctx: CanvasNodeContext, options: {
    ready: boolean;
    canStart(): boolean;
    openSession(): CadFileSession;
    inline?: CanvasInlinePanel;
    uploadReferences?: CanvasInlinePanel["uploadReferences"];
}) {
    const { signal } = ctx.scope;
    const nodeId = ctx.node.id;
    const history = useNodeAgentThreads<Turn, ThreadContext, { state: CadTaskState; session: CadFileSession; text: string; textReferences: AgentTextReference[]; supplements: string[] }, CadTaskProgress>(ctx, options.inline, "agent-history", "CAD");
    const { running, liveTurn, status, setStatus, compactNotice, setCompactNotice, task, taskProgress, invalidateTask } = history.forThread(history.selected);
    const turns = history.active?.turns ?? [];
    const [model, setModel] = useState("");
    const [, refreshSettings] = useState(0);
    const [settingsError, setSettingsError] = useState("");
    const [settingsSaving, setSettingsSaving] = useState(false);
    const savingSettings = useRef(false);
    const [prompt, setPrompt] = useState("");
    const [uploads, setUploads] = useState<AgentAttachment[]>([]);
    const [uploading, setUploading] = useState(false);
    const uploadInFlight = useRef(false);
    const [referenceError, setReferenceError] = useState("");

    function removeReferenceNode(sourceNodeId: string) {
        if (running.current) return;
        setReferenceError("");
        void removeAgentReference(ctx, sourceNodeId).catch(error => { if (!signal.aborted) setReferenceError(errorText(error)); });
    }

    const snapshot = useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const upstream = useMemo(() => ctx.getUpstream(), [ctx, snapshot.nodes, snapshot.connections]);
    const referenceNodes = useMemo(() => getAgentReferenceNodes(upstream, snapshot.nodes, nodeId, snapshot.connections), [upstream, snapshot.nodes, snapshot.connections, nodeId]);
    const defaults = useMemo(() => upstreamAttachments(referenceNodes), [referenceNodes]);
    const attachments = useMemo(() => [...defaults, ...uploads], [defaults, uploads]);
    const promptSources = useMemo(() => buildAgentPromptSources(upstream, snapshot.nodes, nodeId, snapshot.connections, undefined, attachments, attachmentDocuments(turns, [])), [upstream, snapshot.nodes, snapshot.connections, nodeId, attachments, turns]);
    const textReferences = referenceNodes.flatMap(agentTextReferences);
    const materialNetwork = ctx.plugin.capabilities.get(networkCapability, ctx.plugin.scope);
    const materialLibrary = materialNetwork ? createMaterialLibrary(materialNetwork) : undefined;
    const agentSession = useNodeAgentSession(ctx, history, options.inline);
    const { session, selection, codexDraft } = agentSession;
    const models = session?.codex?.models.map(value => ({ value, label: value })) ?? ctx.models.listModels({ capability: "text" });
    const selectedModel = selection?.model ?? (session?.model || model || ctx.models.defaultModel({ capability: "text" }));
    const settings = session && !session.nativeLabel ? ctx.models.getTextAgentSettings?.({ model: selectedModel }) : undefined;
    const storedContext = history.active?.context;
    const usage = useMemo(() => selection ? undefined : getAgentUsage(history.active?.turns.flatMap(turn => turn.metrics?.usage ? [turn.metrics.usage] : []) ?? []), [!!selection, history.active?.turns]);
    const latestMetrics = turns.findLast(turn => turn.metrics)?.metrics;
    const saved = options.inline?.agentRuns?.snapshot?.(history.selected);
    const agentSnapshot = session && agentDisplaySnapshot(saved, {
        native: !!selection, model: selection?.model ?? models.find(option => option.value === selectedModel)?.label ?? selectedModel,
        effort: selection?.effort, settings, running: history.busy(history.selected), status: history.status(history.selected),
        goal: saved?.goal ?? selection?.interaction, usage, current: latestMetrics?.usage, speed: latestMetrics?.outputTokensPerSecond,
        contextTokens: storedContext?.model === selectedModel ? storedContext.tokens : undefined,
    });
    const boundary = storedContext?.throughTurnId ? turns.findIndex(turn => turn.id === storedContext.throughTurnId) : -1;
    const contextTurns = turns.slice(boundary + 1);
    const contextMessages = (rows = contextTurns): NonNullable<RunTextAgentInput["history"]> => rows.flatMap(turn => {
        const attachments = savedAttachments(turn);
        return [
            { role: "user" as const, content: turn.prompt + formatAgentTextReferences(turn.textReferences) + formatAttachmentContext("本轮附件", attachments), references: attachmentImageReferences(attachments) },
            ...(turn.result ? [{ role: "assistant" as const, content: turn.result.summary }] : turn.error ? [{ role: "assistant" as const, content: turn.error }] : []),
        ];
    });

    function updatedContext(result: RunTextAgentResult, sentTurns: Turn[], runModel: string, previous?: ThreadContext): ThreadContext {
        const compressed = result.compaction;
        const lastCovered = compressed && sentTurns[sentTurns.length - compressed.keptTurns - 1];
        return {
            model: runModel,
            tokens: result.contextTokens,
            summary: compressed?.summary ?? previous?.summary,
            throughTurnId: lastCovered?.id ?? previous?.throughTurnId,
        };
    }

    async function compact() {
        if (!ctx.models.runTextAgent || running.current || savingSettings.current || uploading || !history.canSend || !history.canWrite() || contextTurns.length <= 2 || signal.aborted) return;
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        const run = history.forThread(history.selected).begin(controller, active, false, false);
        let saved = false;
        setCompactNotice("");
        setStatus("正在压缩上下文");
        try {
            const result = await ctx.models.runTextAgent({ prompt: "", projectConversation: { nodeId: ctx.node.id, threadId: history.selected, userText: "" }, tools: {}, model: selectedModel, history: contextMessages(), context: { summary: storedContext?.summary }, compactContext: true, signal: active });
            active.throwIfAborted();
            if (!result.compaction) throw new Error("CAD 对话上下文压缩失败，请重试。");
            saved = await history.saveContext(updatedContext(result, contextTurns, selectedModel, storedContext));
            if (saved && !signal.aborted) setCompactNotice("已总结较早内容，保留最近两轮原文。完整聊天记录仍可查看。");
        } catch (error) {
            if (!signal.aborted) setCompactNotice(active.aborted ? "已停止压缩上下文。" : errorText(error));
        } finally {
            run.finish(saved ? "已完成" : "失败");
        }
    }

    async function start(text: string, delegated: boolean, caller: AbortSignal, resume = false, draft = snapshotDraft(""), threadId = history.selected, report?: Parameters<NodeAgentRun>[3], resumeGoal = false, dispatch?: NodeDispatch) {
        const slot = history.forThread(threadId);
        const { running, setStatus, setLiveTurn, setCompactNotice, record, task, setTaskProgress, invalidateTask } = slot;
        const thread = history.lookup(threadId);
        const turns = thread?.turns ?? [];
        const storedContext = thread?.context;
        const boundary = storedContext?.throughTurnId ? turns.findIndex(turn => turn.id === storedContext.throughTurnId) : -1;
        const contextTurns = turns.slice(boundary + 1);
        if (!draft) throw new Error("CAD 任务的参考内容不可用");
        if (!options.ready) throw new Error("CAD 图纸尚未就绪");
        if (running.current || savingSettings.current || uploading || !options.canStart()) throw new Error("CAD 有正在执行的任务");
        if (!history.canWrite()) throw new Error("CAD 聊天记录暂时不可用");
        if (!resume && (task.current?.state.plan || task.current?.state.pendingSave)) throw new Error("请先继续或结束当前 CAD 任务。");
        if (resume && !task.current) return { status: "answered" as const, summary: "当前 CAD 任务已失效。" };
        const controller = new AbortController();
        const active = AbortSignal.any([signal, caller, controller.signal]);
        active.throwIfAborted();
        const run = slot.begin(controller, active, delegated, true, dispatch?.id);
        let outcome: "已完成" | "失败" | "待确认" = "失败";
        const entry: Turn = { id: dispatch?.id ?? crypto.randomUUID(), prompt: resume ? text ? `继续任务：${text}` : "继续任务" : text, delegated };
        if ("mentionDraft" in draft) entry.mentionDraft = draft.mentionDraft;
        const sent = snapshotAttachments(entry.id, draft.attachments);
        if (sent.length) entry.attachments = sent;
        if (draft.textReferences.length) entry.textReferences = draft.textReferences;
        entry.round = { startedAt: slot.startedAt, roundId: resume || resumeGoal ? turns.at(-1)?.round?.roundId : entry.id };
        const progress = createNodeAgentProgress(toolLabels, active, slot.startedAt, parts => setLiveTurn({ id: entry.id, parts }), report);
        let accepted = false;
        let nextContext: ThreadContext | undefined;
        let modelText = "";
        let metrics: Turn["metrics"];
        let currentTask = resume ? task.current : null;
        const ezdxf = createEzdxfRuntime();
        setCompactNotice("");
        setStatus("正在保存消息");
        try {
            if (!delegated && run.prepare && !await run.prepare(text, draft.selectedModel, session?.codex?.groupId, toolDescriptions)) throw new Error("本轮引用未确认");
            if (!await record(entry, "submit", undefined, delegated)) throw new Error("CAD 消息尚未保存");
            accepted = true;
            await dispatch?.saved();
            if (!dispatch && !delegated && !resumeGoal) run.consumeDraft(selection?.interaction, () => {
                if (!currentTask?.state.pendingSave && !currentTask?.state.finalized) setPrompt(value => value === prompt ? "" : value);
                const sentIds = new Set(draft.attachments.map(item => item.id));
                setUploads(list => list.filter(item => !sentIds.has(item.id)));
                setReferenceError("");
            });
            await run.wait();
            currentTask ??= { state: { completed: 0 }, session: options.openSession(), text, textReferences: draft.textReferences, supplements: [] };
            task.current = currentTask;
            const attempt = currentTask;
            if (resume && text) attempt.supplements.push(text);
            if (resume) attempt.textReferences = [...new Map([...attempt.textReferences, ...draft.textReferences].map(ref => [ref.id, ref])).values()];
            const instruction = resume ? `原始任务：${attempt.text}\n继续已登记计划，先用 cad_inspect 读取步骤和最新版本。${attempt.supplements.length ? `\n用户补充：${JSON.stringify(attempt.supplements)}` : ""}` : text;
            const contextTokens = storedContext?.model === draft.selectedModel ? storedContext?.tokens : undefined;
            const material = attempt.textReferences;
            const message = material.length ? `参考文本：${JSON.stringify(material)}\n用户任务：${instruction}` : instruction;
            const result = await runCadTask({
                prompt: message + formatAttachmentContext("本轮附件", sent)
                    + formatAttachmentContext("已压缩回合的文件附件", historicalFileAttachments(turns.slice(0, boundary + 1), sent)),
                history: contextMessages(contextTurns), context: { summary: storedContext?.summary, tokens: contextTokens },
                references: attachmentImageReferences(sent), model: draft.selectedModel,
                onProgress: progress.onProgress,
            }, {
                ...attempt.session,
                ...ezdxf,
                materialLibrary,
                readAttachment: readCadAttachments([...historicalFileAttachments(turns, sent), ...sent], ctx.media.read),
                runAgent: async input => {
                    if (!ctx.models.runTextAgent) throw new Error("请更新画布以使用 CAD Agent 工具调用。");
                    const webSearch = ctx.models.getTextAgentSettings?.({ model: draft.selectedModel })?.webSearch;
                    const projectConversation = { resumeGoal, messageId: entry.id, nodeId, threadId, delegated, userText: delegated ? "" : text, codexDraft: draft.codexDraft };
                    const system = delegated ? `${input.system}\n这是画布主 Agent 委派的执行任务。直接使用节点上游附件，按任务实际绘图、校核并保存。户型描图以可识别尺寸定标为毫米，分层绘制墙体、门窗和阳台，核查重复线、断线与轮廓闭合。缺定标依据时向主 Agent 列出缺项，禁止猜测。只报告已验证的项目和剩余问题。` : input.system;
                    const reply = await ctx.models.runTextAgent(traceCadTools({ ...input, documents: attachmentDocuments(turns, sent), system, projectConversation }, active, progress.onTool, webSearch));
                    entry.artifacts = reply.artifacts;
                    modelText = reply.finalText ?? reply.text;
                    metrics = { usage: reply.usage, outputTokensPerSecond: reply.outputTokensPerSecond };
                    nextContext = updatedContext(reply, [...contextTurns, entry], draft.selectedModel, storedContext);
                    return { ...reply, text: modelText };
                },
                onStatus: status => { if (!active.aborted) setStatus(status); },
                onProgress: state => { if (!signal.aborted && task.current === attempt) setTaskProgress(state); },
            }, active, attempt.state);
            if (result.status !== "answered" || (!attempt.state.plan && !attempt.state.pendingSave)) invalidateTask();
            if (!signal.aborted) {
                const failed = result.status === "answered" && (attempt.state.pendingSave || attempt.state.finalized);
                const paused = result.status === "answered" && attempt.state.plan;
                const finished = progress.finish(failed ? "failed" : paused ? "paused" : "done", result.summary.includes(modelText.trim()) ? modelText : "");
                if (result.status === "saved") Object.assign(entry, await history.delivery(threadId, entry.id, entry.artifacts));
                const saved = await record({ ...entry, ...finished, result, metrics }, "finish", nextContext);
                if (saved) outcome = failed ? "失败" : paused ? "待确认" : "已完成";
                if (saved && !signal.aborted && nextContext && nextContext.throughTurnId !== storedContext?.throughTurnId) {
                    setCompactNotice("已总结较早内容，保留最近两轮原文。完整聊天记录仍可查看。");
                }
            }
            return { ...result, artifacts: entry.artifacts };
        } catch (error) {
            if (currentTask && task.current === currentTask) {
                if ((!currentTask.state.plan && !currentTask.state.pendingSave) || signal.aborted) invalidateTask();
                else if (!active.aborted) {
                    try { currentTask.session.assertCurrent?.(signal); }
                    catch { invalidateTask(); }
                }
            }
            if (accepted && !signal.aborted) {
                await record({ ...entry, ...progress.finish(active.aborted ? "stopped" : "failed"), metrics,
                    error: active.aborted ? "任务已停止。" : errorText(error) }, "finish");
            }
            throw error;
        } finally {
            progress.dispose();
            ezdxf.dispose();
            run.finish(outcome);
        }
    }

    function snapshotDraft(input = prompt) {
        if (task.current?.state.pendingSave || task.current?.state.finalized) {
            return { text: "", attachments: [], textReferences: [], resume: true, selectedModel, codexDraft };
        }
        if (!session || agentSession.saving || agentSession.unavailable) return null;
        const resume = Boolean(task.current?.state.plan);
        try {
            const draft = resolveAgentPrompt(input.trim() || (!resume && attachments.length ? "请查看本轮附件。" : ""), promptSources, attachments, textReferences, id => ctx.getNode(id)?.title);
            return { ...draft, resume, selectedModel, codexDraft };
        } catch (error) {
            setReferenceError(errorText(error));
            return null;
        }
    }

    const ready = options.ready && history.ready;
    const delegate: NodeAgentRun = async ({ prompt, resume }, caller, threadId = "delegate", report) => {
        const { running, task } = history.forThread(threadId);
        if (running.current || uploading || savingSettings.current || !options.canStart()) return { status: "failed", summary: "CAD 正在执行其他操作。" };
        const pending = task.current?.state;
        if (pending && !resume) return { status: "paused", summary: "当前节点有未完成的 CAD 任务，请确认后继续。" };
        if (resume && !pending) return { status: "failed", summary: "原 CAD 任务已结束或失效，请核对节点成果。" };
        const result = await start(prompt, true, caller, resume, {
            text: prompt, attachments: defaults, textReferences, selectedModel, codexDraft: undefined, resume: Boolean(resume),
        }, threadId, report);
        const state = task.current?.state;
        if (state?.pendingSave || state?.finalized) return { status: "save_failed", summary: result.summary };
        if (state?.plan) return { status: "paused", summary: result.summary };
        if (result.status !== "saved") return result;
        const file = savedCad(ctx.getNode(nodeId));
        return file ? { ...result, fileName: file.name } : { status: "failed", summary: "未找到已保存的 DXF 原件。" };
    };

    async function addFiles(files: File[]) {
        if (!files.length || uploadInFlight.current) return;
        uploadInFlight.current = true;
        setUploading(true);
        setReferenceError("");
        try {
            if (options.uploadReferences) {
                await options.uploadReferences(files);
                return;
            }
            for (const file of files) {
                if (documentMime(file.name)) {
                    const doc = await uploadAgentDocument(file, ctx.media, signal);
                    setUploads(list => [...list, doc]);
                    continue;
                }
                if (!file.type.startsWith("image/")) throw new Error("请选择参考图片、PDF、Office 或 CSV 文档");
                const image = await ctx.images.store(file, signal, { thumbnail: true });
                URL.revokeObjectURL(image.url);
                if (signal.aborted) return;
                if (!image.storageKey) throw new Error("参考图片未保存");
                const id = crypto.randomUUID();
                setUploads(list => [...list, { id, mentionId: id, name: file.name, mimeType: file.type, modelStorageKey: image.storageKey, source: "upload" }]);
            }
        } catch (error) { if (!signal.aborted) setReferenceError(errorText(error)); }
        finally {
            uploadInFlight.current = false;
            if (!signal.aborted) setUploading(false);
        }
    }

    const conversation = useNodeConversation<Turn>(options.inline, history, {
        model: selectedModel, session, disabled: uploading || !session || agentSession.saving || (!prompt.trim() && !attachments.length) || !!session.missing,
        draft: { text: prompt, attachments: attachments, textReferences },
        snapshot: () => resolveAgentPrompt(prompt.trim() || "请查看本轮附件。", promptSources, attachments, textReferences, id => ctx.getNode(id)?.title),
        original: turn => ({ text: turn.prompt, mentionDraft: turn.mentionDraft, attachments: savedAttachments(turn), textReferences: turn.textReferences ?? [] }),
        restore(draft) {
            setPrompt(draft.mentionDraft ?? draft.text);
            setUploads(draft.attachments.filter(a => a.source === "upload"));
            setReferenceError(draft.attachments.some(a => a.nodeId && !ctx.getNode(a.nodeId)) ? "部分引用已失效，请重新选择后发送。" : "");
        },
        clear() {
            setPrompt(value => value === prompt ? "" : value);
            setUploads(list => list.filter(a => !uploads.includes(a)));
        },
        async send(draft, model, dispatch) {
            const thread = history.lookup(history.selected);
            if (!thread || thread.turns.some(t => t.id === dispatch.id)) throw Error("请先核对原对话的提交记录。");
            return start(draft.text, false, signal, false, { ...draft, resume: false, selectedModel: model, codexDraft: undefined }, history.selected, undefined, false, dispatch);
        },
    });
    return {
        conversation, queue: conversation.queue,
        toolDescriptions, toolLabels,
        artifactScope: { canvasId: ctx.scope.projectId ?? snapshot.projectId, nodeId: ctx.node.id, pluginId: "cadcraft" as const, threadId: history.selected },
        agentSession, missingSession: session?.missing,
        fromRecord: conversation.last?.record,
        restoreDraft(turn: Turn) {
            if (running.current || prompt || uploads.length || uploading) return;
            setUploads(savedAttachments(turn).filter(item => item.source === "upload"));
            setPrompt(turn.mentionDraft ?? turn.prompt);
            setReferenceError("");
        },
        models, model, selectedModel, setModel: (value: string) => { setSettingsError(""); setModel(value); }, prompt, setPrompt(value: string) { setPrompt(value); setReferenceError(""); }, promptReferences: [...promptSources.values()],
        settings, settingsError, settingsSaving: settingsSaving || agentSession.saving, compactNotice, compact, canCompact: contextTurns.length > 2 && history.canSend && !uploading,
        refreshSettings: () => refreshSettings(revision => revision + 1),
        async updateSettings(patch: Parameters<typeof ctx.models.setTextAgentSettings>[0]["patch"]) {
            if (!ctx.models.setTextAgentSettings || !selectedModel || running.current || savingSettings.current) return;
            savingSettings.current = true;
            setSettingsSaving(true);
            setSettingsError("");
            try {
                await ctx.models.setTextAgentSettings({ model: selectedModel, patch });
            } catch (error) {
                if (!signal.aborted) setSettingsError(`模型设置未保存：${errorText(error)}`);
            } finally {
                savingSettings.current = false;
                if (!signal.aborted) {
                    refreshSettings(revision => revision + 1);
                    setSettingsSaving(false);
                }
            }
        },
        turns,
        history, status, liveTurn, attachments, textReferences, snapshot: agentSnapshot && withConversation(agentSnapshot, conversation.queue, history.active?.origin), uploading, referenceError, taskProgress, invalidateTask,
        images: ctx.images, media: ctx.media, readAttachmentFile: ctx.plugin.files.read, signal, removeReferenceNode,
        async removeChat(id: string) {
            if (!await history.remove(id)) return;
            await ctx.models.archiveAgentSession?.({ nodeId: ctx.node.id, threadId: id }).catch(() => setSettingsError("会话绑定未能移除"));
        },
        async selectChat(id: string | null, keepDraft = false) {
            if (uploading || !await history.select(id)) return false;
            if (!keepDraft && !conversation.restore(id)) { setPrompt(""); setUploads([]); }
            setReferenceError("");
            setCompactNotice("");
            return true;
        },
        goalDraft: () => ({ text: "继续当前目标。", attachments: [], textReferences: [], selectedModel, codexDraft: undefined,
            resume: !!task.current?.state.plan, resumeGoal: true }),
        snapshotDraft, delegate,
        sendDraft: (draft: NonNullable<ReturnType<typeof snapshotDraft>> & { resumeGoal?: boolean }, caller: AbortSignal, threadId?: string) => start(draft.text, false, caller, draft.resume, draft, threadId, undefined, draft.resumeGoal),
        isRunning: history.anyRunning,
        stop: () => options.inline?.agentRuns?.stop ? options.inline.agentRuns.stop(history.selected) : running.current?.abort(new Error("用户停止了 CAD 任务")),
        continueTask() {
            if (running.current || (!task.current?.state.plan && !task.current?.state.pendingSave) || uploading || !ready || !history.canSend || !history.canWrite() || !options.canStart() || signal.aborted) return;
            const draft = snapshotDraft();
            if (draft) void start(draft.text, false, signal, true, draft).catch(() => {});
        },
        submit() {
            if (task.current?.state.plan || task.current?.state.pendingSave) return;
            const text = prompt.trim();
            if ((!text && !attachments.length) || running.current || uploading || !ready || !history.canSend || !history.canWrite() || !options.canStart() || signal.aborted) return;
            const draft = snapshotDraft();
            if (draft) void start(draft.text, false, signal, false, draft).catch(() => {});
        },
        fileTypes: options.uploadReferences ? agentCanvasAttachmentAccept : `image/*,${documentAccept}`,
        addFiles,
        removeAttachment(attachment: AgentAttachment) {
            setReferenceError("");
            if (attachment.source === "upstream" && attachment.nodeId) {
                removeReferenceNode(attachment.nodeId);
            } else if (attachment.source === "upload") {
                setUploads(list => list.filter(item => item.id !== attachment.id));
            }
        },
    };
}
export type CadAgent = ReturnType<typeof useCadAgent>;
