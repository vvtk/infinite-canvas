import { documentAccept, messageDocuments } from "@infinite-canvas/shared/agent-document";
import { DocumentCard } from "@infinite-canvas/plugin-sdk/ui/agent-attachment";
import { historicalDocuments } from "@workbench/services/agent/documents";
import { previewDocument } from "./document-preview";
import { Supplements } from "@infinite-canvas/plugin-sdk/ui/agent-process";
import { branchActions, branchHistory, createBranch } from "@workbench/services/agent/branch";
import { BranchSource, HistoryMenu, QueueBar, QueueSend, queueEscape } from "@infinite-canvas/plugin-sdk/ui/agent-queue";
import { ownerOf } from "@workbench/stores/use-creative-project-store";
import { useMessageQueue, queueChoice, checkImages, verifyQueue } from "./use-message-queue";
import { displayReferences } from "@infinite-canvas/shared/agent-references";
import { toolLabels } from "@workbench/lib/agent/tool-labels";
import { useGoalMenu } from "./use-goal-menu";
import { useCodexMode } from "./use-codex-mode";
import type { SlashOptions } from "./slash-menu";
import { CanvasPromptChipInput } from "@workbench/components/canvas/canvas-prompt-chip-input";
import { liveCanvas } from "@workbench/lib/canvas/live-sessions";
import { chatDraft, chatMentions } from "./chat-mentions";
import { toast } from "sonner";
import { agentCommands, modelControls } from "./slash-commands";
import { ArtifactContext, ArtifactList } from "@workbench/components/agent/agent-files";
import { CodexQuestions, QuestionWaiting } from "./codex-questions";
import { CodexConfirmation } from "./codex-confirmation";
import { CodexProposal } from "./codex-proposal";
import { AgentMarkdown } from "@workbench/components/agent/agent-markdown";
import type { ReasoningEffort } from "@infinite-canvas/shared/model-execution";
import { proposalMode, type CodexBinding } from "@infinite-canvas/shared/agent-runtime";
import { useMissingSession } from "@workbench/components/agent/use-native-session";
import { AgentApprovals } from "@workbench/components/agent/agent-approvals";
import { bindingFor, nativeModelsFor, sessionModel, useAgentEngine } from "@workbench/stores/use-agent-engine";
import { stopAgentRun, agentRun, chatKey, useAgentRuns, useVisibleAgent } from "@workbench/stores/use-agent-runs";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMatch } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { nanoid } from "nanoid";
import { AgentComposer, AgentEmptyChat, AgentSend, AgentUsageBar, useAgentStatus, AgentNativeProgress, agentComposerModel, agentComposerToolbar } from "@infinite-canvas/plugin-sdk/ui/agent-panel";
import { ModelPickerControl } from "@infinite-canvas/plugin-sdk/ui/model-picker";
import { Upload } from "lucide-react";
import { Conversation, ConversationContent, ConversationScrollButton } from "@workbench/components/ai-elements/conversation";
import { Message, MessageContent } from "@workbench/components/ai-elements/message";
import { Shimmer } from "@workbench/components/ai-elements/shimmer";
import { AgentAction, AgentParts, AgentProcess, QuestionHistory } from "@infinite-canvas/plugin-sdk/ui/agent-process";
import { agentRows } from "@workbench/lib/agent/agent-rows";

import { ModelPicker } from "@workbench/components/model-picker";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { withConversation } from "@infinite-canvas/plugin-sdk";
import { useChatSnapshot } from "./use-chat-snapshot";
import { agentActivity } from "@infinite-canvas/plugin-sdk";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { modelOptionLabel, useConfigStore } from "@workbench/stores/use-config-store";
import { useAgentStore } from "@workbench/stores/use-agent-store";
import { holdChatDraft, saveCanvasBranch, useAgentChatStore, type AgentChatItem, type ChatSubmission } from "@workbench/stores/use-agent-chat-store";
import { delegateNodeType, sketchupTool, delegationCard } from "@workbench/lib/agent/professional-agents";
import { createChatSubmission, sendAgentMessage } from "@workbench/services/api/agent-chat";
import { AgentChatSettings } from "./agent-chat-settings";
import { AgentChatImages } from "./agent-chat-images";
import { useAgentImages } from "./use-agent-images";
import "./agent-chat.css";

const modelTrigger = `${agentComposerModel} rounded-lg bg-current/5 hover:bg-current/10`;
const starterPrompts = ["帮我整理当前画布上的节点", "根据画布内容写一段分镜文案", "用现有图片生成一组风格统一的新图"];


export function AgentChat() {
    const projectId = useMatch("/canvas/:id")!.params.id!;
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const config = useConfigStore((state) => state.config);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const threadId = useAgentChatStore((state) => state.activeThreadIds[projectId]);
    const thread = useAgentChatStore((state) => state.threads.find((item) => item.id === threadId));
    const storageError = useAgentChatStore((state) => state.storageError);
    const threadLocked = useAgentChatStore((state) => state.receiving.has(threadId) || state.deletions.has(threadId));
    const draftThread = useMemo(() => threadId ?? nanoid(), [projectId, threadId]);
    const key = chatKey(projectId, draftThread);
    const localRun = useAgentRuns(state => state.runs[key]);
    const live = useAgentRuns(state => state.live[key]);
    const compacting = live?.compacting ?? false;
    const panelOpen = useAgentStore(state => state.panelOpen && state.activeTab === "chat");
    useVisibleAgent(panelOpen ? key : undefined);
    const { images, documents, adding, error: imageError, addImages, removeImage, restoreImages, capture } = useAgentImages(projectId, threadId, draftThread);
    const nodes = useAgentStore(state => state.canvasContext?.snapshot.projectId === projectId ? state.canvasContext.snapshot.nodes : undefined);
    const mentions = useMemo(() => chatMentions(nodes ?? [], images, documents, historicalDocuments(thread?.items, documents)), [nodes, images, documents, thread?.items]);
    const preparing = useRef(false);
    const fileRef = useRef<HTMLInputElement>(null);
    const activeImagePreview = useRef<(() => void) | null>(null);
    const [prompt, setPrompt] = useState("");
    const editedPrompt = useRef("");
    editedPrompt.current = prompt;
    const transferred = useRef<{ text: string; images: typeof images; documents: typeof documents } | undefined>(undefined);
    const drafts = useRef(new Map<string, { text: string; images: typeof images; documents: typeof documents }>());
    const latest = useRef({ text: prompt, images, documents });
    const previousKey = useRef(key);
    useLayoutEffect(() => {
        if (previousKey.current === key) latest.current = { text: prompt, images, documents };
    }, [key, prompt, images, documents]);
    const pending = useRef<ChatSubmission | undefined>(undefined);
    const [notice, setNotice] = useState<{ threadId?: string; text: string }>();
    const saveError = notice?.threadId === draftThread ? notice?.text : undefined;
    const hasDraft = Boolean(prompt || images.length || documents.length || adding);
    useLayoutEffect(() => { if (threadId && hasDraft) return holdChatDraft(threadId); }, [threadId, hasDraft]);
    const ready = useAgentChatStore((state) => state.ready);
    const items = live?.liveItems ?? thread?.items;
    const lastRound = items?.findLast(item => item.round)?.round;
    const busy = Boolean(localRun);
    const saving = Boolean(localRun && !live);
    // 替换停止按钮，避免按下时的回复结束后，松开鼠标或空格却激活下一轮。
    const actionKey = useMemo(() => localRun ? crypto.randomUUID() : "send", [localRun]);
    const questions = panelOpen ? live?.pendingQuestions?.[0] : undefined;
    const thinking = busy && !live?.pendingPlan && !saving && !items?.some((item) => item.status === "running" && (item.role === "tool" || item.text));
    const engineState = useAgentEngine();
    const [draftBinding, setDraftBinding] = useState<CodexBinding>();
    const engineBinding = bindingFor(thread);
    const missingSession = useMissingSession(threadId, engineBinding, busy);
    const nativeBinding = engineBinding.engineId === "codex" ? engineBinding : undefined;
    const codex = !thread && draftBinding && draftBinding.groupId === nativeBinding?.groupId ? draftBinding : nativeBinding;
    const settingsDisabled = busy || threadLocked || !ready || storageError || Boolean(saveError && pending.current?.write);
    const updateCodex = (patch: Partial<Pick<CodexBinding, "model" | "effort">>) => {
        if (!codex || settingsDisabled || agentRun(key)) return;
        const binding = { ...codex, ...patch };
        if (thread) useAgentChatStore.getState().updateThread(thread.id, { binding });
        else setDraftBinding(binding);
    };
    const model = thread?.items.length || thread?.origin ? sessionModel(engineBinding, config.textModel) : config.textModel;
    const snapshot = useChatSnapshot(key, config, model, codex, items, thread?.contextTokens);

    const activity = agentActivity(snapshot);

    useLayoutEffect(() => {
        pending.current = undefined;
        setNotice((current) => current?.threadId === draftThread ? current : undefined);
        setDraftBinding(undefined);
        if (!transferred.current && previousKey.current !== key && (latest.current.text || latest.current.images.length || latest.current.documents.length)) {
            drafts.current.set(previousKey.current, latest.current);
        }
        previousKey.current = key;
        transferred.current ??= drafts.current.get(key);
        drafts.current.delete(key);
        latest.current = transferred.current ?? { text: "", images: [], documents: [] };
        setPrompt(latest.current.text);
        if (transferred.current) restoreImages(transferred.current.images, transferred.current.documents);
        transferred.current = undefined;
    }, [projectId, draftThread]);

    const batch = capture();
    const snapshotDraft = async () => {
        if (!batch || batch.signal.aborted) throw Error("当前对话已切换。");
        const draft = await mentions.snapshot(prompt, batch.signal);
        const current = useAgentStore.getState().canvasContext?.snapshot;
        if (draft.mentions?.nodeIds.length && (current?.projectId !== projectId || current.nodes !== nodes &&
            draft.mentions.nodeIds.some(id => current.nodes.find(node => node.id === id) !== nodes?.find(node => node.id === id)))) {
            throw Error("引用的画布节点已更改，请核对后重新发送。");
        }
        if (latest.current.text !== prompt || latest.current.images !== images || latest.current.documents !== documents) throw Error("草稿已更改，请核对后重新发送。");
        return draft;
    };
    const queue = useMessageQueue(key, { surface: "canvas", sessionId: draftThread, canvasId: projectId, projectId: ownerOf(`canvas:${projectId}`)?.id },
        queueChoice(engineBinding, model, live?.nextMode?.mode === "none" ? undefined : live?.nextMode?.mode), async (queued, saved) => {
            const source = useAgentChatStore.getState().threads.find(t => t.projectId === projectId && t.id === draftThread);
            if (!source || queued.target.sessionId !== draftThread || queued.target.canvasId !== projectId) throw Error("原画布对话不可用。");
            const images = queued.draft.images as typeof source.items[number]["images"];
            await checkImages(images ?? []);
            verifyQueue(queued, bindingFor(source));
            const refs = queued.draft.mentions as AgentChatItem["mentions"];
            const currentNodes = liveCanvas(projectId)?.getSnapshot().nodes;
            if (refs?.nodeIds.some(id => !currentNodes?.some(node => node.id === id))) throw Error("引用的画布节点已移除，请编辑后继续。");
            const submission = createChatSubmission(projectId, queued.draft.text, images, draftThread, undefined, refs, queued.draft.documents as typeof documents);
            await sendAgentMessage(projectId, queued.draft.text, { images, queued, saved, submission });
        }, {
            recorded: id => !!useAgentChatStore.getState().threads.find(t => t.projectId === projectId && t.id === draftThread)?.items.some(i => i.id === id && i.role === "user"),
            draft: { text: prompt, images, documents }, disabled: threadLocked || adding || saving || !ready,
            snapshot: snapshotDraft,
            steerText: draft => [draft.text, (draft.mentions as AgentChatItem["mentions"])?.context].filter(Boolean).join("\n"),
            restore(draft) {
                const value = chatDraft(draft as Pick<AgentChatItem, "text" | "images" | "documents" | "mentions">);
                setPrompt(value.text);
                restoreImages(value.images, value.documents);
            },
            clear() { if (batch && !batch.signal.aborted) { batch.received(); setPrompt(value => value === prompt ? "" : value); } },
        });
    const { statusDialog, openStatus } = useAgentStatus(key, withConversation(snapshot, queue, thread?.origin), theme);
    const queueSend = busy || !!queue.items.length;
    const send = async () => {
        if (queueSend) return queue.submit();
        const history = useAgentChatStore.getState();
        if ((!prompt && !images.length && !documents.length) || busy || adding || !ready || agentRun(key) || history.receiving.has(threadId) || history.deletions.has(threadId) || history.activeThreadIds[projectId] !== threadId) return;
        if (!batch || preparing.current) return;
        preparing.current = true;
        let draft: Awaited<ReturnType<typeof snapshotDraft>>;
        try { draft = await snapshotDraft(); }
        catch (error) { if (!batch.signal.aborted) toast.error((error as Error).message); return; }
        finally { preparing.current = false; }
        if (batch.signal.aborted || agentRun(key) || useAgentChatStore.getState().activeThreadIds[projectId] !== threadId) return;
        const previous = pending.current;
        const unchanged = previous?.item.text === draft.text && previous.item.mentions?.draft === draft.mentions?.draft &&
            previous.item.mentions?.context === draft.mentions?.context && previous.item.images?.length === draft.images.length &&
            JSON.stringify(previous.item.documents) === JSON.stringify(draft.documents) &&
            draft.images.every((image, index) => image.storageKey === previous.item.images![index].storageKey);
        const submission = unchanged ? previous : createChatSubmission(projectId, draft.text, draft.images, draftThread, previous, draft.mentions, draft.documents);
        if (!thread && !submission.write) submission.codexBinding = codex;
        pending.current = submission;
        setNotice(undefined);
        void sendAgentMessage(projectId, draft.text, { images: draft.images, submission, signal: batch.signal, onSaved(state) {
            if (batch.signal.aborted || pending.current !== submission) return;
            pending.current = undefined;
            if (state === "previous") {
                setNotice({ threadId: draftThread, text: "上次消息已在原对话中保存，当前草稿仍在。请核对后再发送。" });
                return;
            }
            const clear = () => {
                if (batch.signal.aborted) return;
                batch.received();
                setPrompt(value => value === prompt ? "" : value);
            };
            const run = agentRun(key);
            if (state === "current" && run && proposalMode(codex?.interaction) === "goal") run.acceptDraft = clear;
            else clear();
            if (state === "advanced") setNotice({ threadId: submission.threadId, text: "消息已保存，对话已有后续内容，本次未再请求回复。" });
        }, onSaveError(error) {
            if (batch.signal.aborted || pending.current !== submission) return;
            if (error instanceof PluginError && error.code === "PLUGIN_CONFLICT") {
                pending.current = undefined;
                setNotice({ threadId: draftThread, text: "对话已更改，请核对聊天记录和草稿后重新发送。" });
            } else setNotice({ threadId: draftThread, text: "消息尚未确认保存。草稿已保留，请重试发送。" });
        } });
    };

    const mode = useCodexMode(key, draftThread, codex, codex && {
        resumeGoal() {
            if (useAgentChatStore.getState().activeThreadIds[projectId] === draftThread) void sendAgentMessage(projectId, "", { resumeGoal: true });
        },
        interaction: codex.interaction,
        choose(interaction) {
            const history = useAgentChatStore.getState();
            const saved = history.threads.find(t => t.id === draftThread && t.projectId === projectId)?.binding;
            if (saved?.engineId === "codex") history.updateThread(draftThread, { binding: { ...saved, interaction } });
            else if (!thread) setDraftBinding({ ...codex, interaction });
        },
    });
    const { codexMode, goalLine } = useGoalMenu(key, missingSession ? undefined : mode, theme);
    const history = branchActions(thread?.items ?? [], !missingSession && !!nativeBinding?.nativeThreadId, (user, items, position, native) => {
        if (!thread || threadLocked || storageError) return;
        void createBranch({ key, sessionId: thread.id, title: thread.title, binding: engineBinding, canvasId: projectId,
            roundId: user.id, position, native, session: id => id,
            valid: () => useAgentChatStore.getState().threads.includes(thread) && !useAgentChatStore.getState().deletions.has(thread.id),
            async save(id, binding, origin) {
                await saveCanvasBranch({ id, projectId, title: `${thread.title} · 分支`, updatedAt: new Date().toISOString(), origin, ...branchHistory(items, thread.messages, binding, position === "before" ? user.round : undefined) });
                const store = useAgentChatStore.getState();
                if (store.activeThreadIds[projectId] !== thread.id || batch?.signal.aborted) return;
                drafts.current.set(key, latest.current);
                transferred.current = position === "before" ? chatDraft(user) : { text: "", images: [], documents: [] };
                store.selectThread(projectId, id);
            },
        });
    });
    const compact = !settingsDisabled && threadId && items?.some(i => i.role === "user") ? () => void sendAgentMessage(projectId, "", { compact: true }) : undefined;
    const slash: SlashOptions = { theme, scope: { canvasId: projectId, groupId: codex?.groupId, model }, items: () => agentCommands({
        ...modelControls(config, codex?.model ?? model, !!settingsDisabled,
            codex ? model => updateCodex({ model }) : thread?.items.length ? undefined : model => updateConfig("textModel", model),
            codex ? { models: nativeModelsFor(engineState, codex), effort: codex.effort as ReasoningEffort, update: effort => updateCodex({ effort }) } : undefined),
        codexMode, openStatus, queue, fork: history.fork,
        history: () => useAgentStore.getState().setAgentState({ activeTab: "history" }),
        mcp: () => useAgentStore.getState().setAgentState({ activeTab: "mcp" }),
        create: ready && !storageError && !adding ? () => {
            transferred.current = { text: editedPrompt.current, images, documents };
            useAgentChatStore.getState().createThread(projectId);
        } : undefined,
        compact,
    }) };

    const renderItem = (item: AgentChatItem) => {
        const card = item.role === "tool" ? delegationCard(item) : undefined;
        const delegated = !!delegateNodeType(item.toolName);
        const nodeId = item.toolName === sketchupTool && (item.toolInput as { nodeId?: string } | undefined)?.nodeId;
        const childScope = typeof nodeId === "string" ? { canvasId: projectId, threadId: `delegate:${threadId}`, pluginId: "sketchup-viewer" as const, nodeId } : undefined;
        if (item.questions) return <QuestionHistory key={item.id} record={item.questions} />;
        return item.role === "tool" ? (
            <div key={item.id} className="min-w-0">
                <AgentAction initiallyOpen={delegated && busy && item.status === "running"} name={item.toolName ?? ""} title={card?.title} label={toolLabels[item.toolName!]}
                    status={item.status ?? "done"} input={item.toolInput} output={item.toolOutput}>
                    {item.childParts?.length ? <div className="ml-2 space-y-2 border-l border-border pl-3 text-sm text-foreground"><AgentParts parts={item.childParts} renderText={text => <AgentMarkdown text={text} scope={childScope} running={item.status === "running"} />} /></div> : null}
                </AgentAction>
            </div>
        ) : item.role === "user" ? (
            <Message key={item.id} from="user" className="max-w-[85%]">
                {messageDocuments(item).map(doc => <DocumentCard key={doc.id} file={doc} preview={previewDocument} />)}
                {item.images?.length ? <AgentChatImages key={`${projectId}:${threadId}`} images={item.images} activePreview={activeImagePreview} /> : null}
                {item.text ? <MessageContent className="whitespace-pre-wrap break-words leading-7">{displayReferences(item.text)}</MessageContent> : null}
                <Supplements insert={text => setPrompt(value => value ? `${value}\n${text}` : text)} items={item.round?.supplements ?? (localRun?.roundId === item.id && !item.round?.endedAt ? live?.supplements : undefined)}/>
                {item.round?.outcome === "failed" && (item.documents?.length || item.mentions || displayReferences(item.text) !== item.text) && !busy && !hasDraft && !missingSession &&
                    <Button type="button" size="xs" variant="ghost" onClick={() => { const draft = chatDraft(item); restoreImages(draft.images, draft.documents); setPrompt(draft.text); }}>恢复草稿重试</Button>}
            </Message>
        ) : item.role === "error" || item.role === "notice" ? (
            <div key={item.id} className="text-sm leading-6" style={{ color: theme.node.muted }}>
                <p role="status">{item.text}</p>
                <Supplements items={item.round?.supplements} insert={text => setPrompt(value => value ? `${value}\n${text}` : text)}/>
            </div>
        ) : item.phase === "plan" || item.phase === "goal" ? (
            <CodexProposal key={item.id} mode={item.phase} text={item.text} theme={theme} />
        ) : item.text ? (
            <Message key={item.id} from="assistant" className="max-w-full">
                <AgentMarkdown text={item.text} running={item.status === "running"} />
            </Message>
        ) : null;
    };

    return (
        <>
            {statusDialog}
            <BranchSource origin={thread?.origin} open={thread?.origin && useAgentChatStore.getState().threads.some(t => t.id === thread.origin?.sourceSessionId && t.projectId === projectId) ? () => useAgentChatStore.getState().selectThread(projectId, thread.origin!.sourceSessionId) : undefined}/>
            {!items?.length ? (
                <AgentEmptyChat title="描述你想在画布上完成的事情" prompts={starterPrompts} theme={theme} disabled={threadLocked} onSelect={setPrompt} />
            ) : <Conversation className="min-h-0 flex-1">
                <ConversationContent className="gap-5 px-5 py-5">
                    <ArtifactContext.Provider value={{ canvasId: projectId, threadId }}>
                    {agentRows(items, busy).map(({ item, artifacts, process }) => artifacts ? <ArtifactList key={`files:${item.id}`} files={artifacts} scope={{ canvasId: projectId, threadId }} /> : !process ? <div className="group/history relative min-w-0" key={item.id}>{renderItem(item)}<HistoryMenu actions={!busy ? history.actions.get(item.id) : undefined}/></div> : (
                        <div key={`process:${item.id}`} className="min-w-0 space-y-3">
                            <AgentProcess round={process.round} running={process.running}>{process.items.map(renderItem)}</AgentProcess>
                            {process.items.map(entry => {
                                const notice = delegationCard(entry)?.notice;
                                return notice && <p key={entry.id} role="status" className="whitespace-pre-wrap wrap-anywhere text-sm">{notice}</p>;
                            })}
                            {process.receipt && !delegationCard(process.receipt)?.notice && <p className="text-sm">{delegationCard(process.receipt)?.title ?? process.receipt.text}</p>}
                        </div>
                    ))}
                    </ArtifactContext.Provider>
                    {!busy && codex && lastRound && !lastRound.endedAt &&
                        <p role="status" className="text-sm text-muted-foreground">上次任务已中断，请重新发送消息。</p>}
                    <AgentNativeProgress snapshot={snapshot} />
                    {questions ? <QuestionWaiting source={questions.source} stop={() => void stopAgentRun(localRun)} /> : (activity || thinking) && !live?.pendingPlan && snapshot.status !== "等待审批" ? <div role="status" aria-live="polite"><Shimmer className="text-sm">{activity ?? (compacting ? "正在压缩上下文…" : "正在思考…")}</Shimmer></div> : null}
                </ConversationContent>
                <ConversationScrollButton aria-label="回到最新消息" />
            </Conversation>}
            <div className="grid max-h-[85%] min-h-0 grid-cols-1 overflow-y-auto px-3 pb-3">
                {saveError || storageError ? <p role="alert" className="mb-2 text-xs" style={{ color: theme.node.muted }}>{saveError || "聊天记录暂时无法读取或保存，请检查存储后重试。"}{storageError && <Button type="button" variant="ghost" size="xs" onClick={() => void useAgentChatStore.getState().flush().catch((error) => console.error("[agent] retry chat storage", error))}>重试聊天记录</Button>}</p> : null}
                {!questions && <><AgentUsageBar theme={theme} snapshot={snapshot} onOpen={openStatus} />
                {imageError || adding ? <p role="status" className="mb-2 text-xs" style={{ color: theme.node.muted }}>{adding ? "正在添加附件…" : imageError}</p> : null}
                </>}
                <div key={key} className="thin-scrollbar min-h-24 overflow-y-auto empty:hidden">
                    <AgentApprovals session={key} />
                </div>
                {questions ? <CodexQuestions pending={questions} theme={theme} /> : panelOpen && live?.pendingPlan ? <CodexConfirmation key={key} pending={live.pendingPlan} theme={theme} /> : missingSession ? <div className="space-y-2 text-xs">本机无法恢复原生会话，历史记录可查看。
                    <Button variant="outline" size="sm" onClick={history.record}>基于此记录新建对话</Button></div> : <AgentComposer theme={theme} onKeyDown={e => queueEscape(e, queue)} onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.stopPropagation(); } }} onDrop={(event) => { if (event.dataTransfer.files.length) { event.preventDefault(); event.stopPropagation(); void addImages(Array.from(event.dataTransfer.files)); } }} onPaste={(event) => { const files = Array.from(event.clipboardData.files); if (files.length) { event.preventDefault(); event.stopPropagation(); void addImages(files); } }}>
                    <QueueBar queue={queue} theme={theme}/>
                    {goalLine}
                    {!!documents.length && <div className="flex gap-2 overflow-x-auto">{documents.map(doc => <DocumentCard key={doc.id} file={doc} preview={previewDocument} onRemove={saving ? undefined : () => removeImage(doc.storageKey)} />)}</div>}
                    {images.length ? <AgentChatImages key={`${projectId}:${threadId}`} images={images} activePreview={activeImagePreview} onRemove={removeImage} removeDisabled={saving} /> : null}
                    <CanvasPromptChipInput key={`prompt:${draftThread}`} slash={slash} references={mentions.candidates} readOnly={threadLocked || saving}
                        ariaLabel="聊天内容" placeholder="告诉我你想做什么，按 @ 引用节点或附件…" className="agent-chat-input w-full rounded-xl"
                        value={prompt} onChange={value => { editedPrompt.current = value; setPrompt(value); }} onSubmit={send} />
                    <div key={draftThread} className={`${agentComposerToolbar} -mx-1`}>
                        <input ref={fileRef} type="file" accept={`image/*,${documentAccept}`} multiple hidden onChange={(event) => { void addImages(Array.from(event.target.files!)); event.target.value = ""; }} />
                        <Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label="添加附件" title="添加附件，也可粘贴或拖入" disabled={saving || threadLocked || adding || !ready || storageError} onClick={() => fileRef.current?.click()}><Upload className="size-4" /></Button>
                        <AgentChatSettings session={key} theme={theme} model={codex?.model ?? model} busy={!!settingsDisabled} compact={compact}
                            native={codex && { snapshot, effort: codex.effort, change: effort => updateCodex({ effort }) }} />
                        <div className="min-w-0 flex-1">
                            {codex ? <ModelPickerControl className={modelTrigger} value={codex.model} options={nativeModelsFor(engineState, codex)} label={name => name}
                                disabled={settingsDisabled} triggerTitle={codex.model || undefined} onChange={model => updateCodex({ model })} unavailableLabel={`${codex.model}（当前不可用）`} />
                            : thread?.items.length && model ? <span className="block truncate text-xs" title="新建对话可更换模型">{modelOptionLabel(config, model)}</span>
                            : <ModelPicker config={config} capability="text" value={config.textModel} onChange={(model) => updateConfig("textModel", model)} className={modelTrigger} />}
                        </div>
                        {queueSend && hasDraft && <QueueSend queue={queue}/>}
                        {(!queueSend || busy) && <AgentSend key={actionKey} running={Boolean(localRun)} label={saving ? "取消发送" : localRun ? "停止回复" : saveError && pending.current ? "重试发送" : "发送消息"} disabled={!localRun && (busy || (!prompt && !images.length && !documents.length) || adding || !ready || threadLocked)} onClick={localRun ? () => {
                            const history = useAgentChatStore.getState();
                            if (agentRun(key) === localRun && history.activeThreadIds[projectId] === threadId && useAgentStore.getState().canvasContext?.snapshot.projectId === projectId) void stopAgentRun(localRun);
                        } : send} />}
                    </div>
                </AgentComposer>}
            </div>
        </>
    );
}
