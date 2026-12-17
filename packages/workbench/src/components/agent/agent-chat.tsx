import type { CodexBinding } from "@infinite-canvas/shared/agent-runtime";
import { useMissingSession, transcript } from "@workbench/components/agent/use-native-session";
import { AgentApprovals } from "@workbench/components/agent/agent-approvals";
import { bindingFor, nativeModelsFor, sessionModel, useAgentEngine } from "@workbench/stores/use-agent-engine";
import { agentRun, chatKey, useAgentRuns, useVisibleAgent } from "@workbench/stores/use-agent-runs";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMatch } from "react-router-dom";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { nanoid } from "nanoid";
import { AgentComposer, AgentEmptyChat, AgentPrompt, AgentSend, AgentUsageBar, agentComposerModel, agentComposerToolbar } from "@infinite-canvas/plugin-sdk/ui/agent-panel";
import { ModelPickerControl } from "@infinite-canvas/plugin-sdk/ui/model-picker";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger } from "@infinite-canvas/plugin-sdk/ui/select";
import { Settings2, Upload } from "lucide-react";
import { generationLevelLabels } from "@workbench/constant/labels";
import { Conversation, ConversationContent, ConversationScrollButton } from "@workbench/components/ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "@workbench/components/ai-elements/message";
import { Shimmer } from "@workbench/components/ai-elements/shimmer";
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput } from "@workbench/components/ai-elements/tool";

import { ModelPicker } from "@workbench/components/model-picker";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { getAgentUsage } from "@infinite-canvas/plugin-sdk";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { modelOptionLabel, findGroupModel, useConfigStore } from "@workbench/stores/use-config-store";
import { useAgentStore } from "@workbench/stores/use-agent-store";
import { holdChatDraft, useAgentChatStore, type ChatSubmission } from "@workbench/stores/use-agent-chat-store";
import { delegationCard } from "@workbench/lib/agent/professional-agents";
import { createChatSubmission, sendAgentMessage } from "@workbench/services/api/agent-chat";
import { AgentChatSettings } from "./agent-chat-settings";
import { AgentChatImages } from "./agent-chat-images";
import { useAgentImages } from "./use-agent-images";
import "./agent-chat.css";

const modelTrigger = `${agentComposerModel} rounded-lg bg-current/5 hover:bg-current/10`;
const starterPrompts = ["帮我整理当前画布上的节点", "根据画布内容写一段分镜文案", "用现有图片生成一组风格统一的新图"];

const toolLabels: Record<string, string> = {
    canvas_get_state: "读取画布", canvas_get_nodes: "读取节点详情", canvas_list_models: "查看模型", canvas_apply_ops: "编排画布",
    canvas_create_text_nodes: "创建文本", canvas_create_generation_flow: "创建生成流程",
    generation_get_status: "查看生成进度", prompts_search: "搜索提示词", assets_list: "查看资产", assets_add: "添加资产",
    web_search: "联网搜索",
    codex_command: "执行命令",
    codex_files: "修改工作文件",
    canvas_list_references: "查看参考图", canvas_insert_media: "插入素材", canvas_view_image: "查看图片",
};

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
    const panelOpen = useAgentStore(state => state.panelOpen);
    useVisibleAgent(panelOpen ? key : undefined);
    const { images, adding, error: imageError, addImages, removeImage, capture } = useAgentImages(projectId, threadId, draftThread);
    const fileRef = useRef<HTMLInputElement>(null);
    const activeImagePreview = useRef<(() => void) | null>(null);
    const [prompt, setPrompt] = useState("");
    const transferred = useRef("");
    const pending = useRef<ChatSubmission | undefined>(undefined);
    const [notice, setNotice] = useState<{ threadId?: string; text: string }>();
    const saveError = notice?.threadId === draftThread ? notice?.text : undefined;
    const hasDraft = Boolean(prompt || images.length || adding);
    useLayoutEffect(() => { if (threadId && hasDraft) return holdChatDraft(threadId); }, [threadId, hasDraft]);
    const ready = useAgentChatStore((state) => state.ready);
    const items = live?.liveItems ?? thread?.items;
    const busy = Boolean(localRun);
    const saving = Boolean(localRun && !live);
    // 替换停止按钮，避免按下时的回复结束后，松开鼠标或空格却激活下一轮。
    const actionKey = useMemo(() => localRun ? crypto.randomUUID() : "send", [localRun]);
    const thinking = busy && !saving && !items?.some((item) => item.status === "running" && (item.role === "tool" || item.text));
    const usage = useMemo(() => getAgentUsage(items?.flatMap((item) => item.usage ? [item.usage] : []) ?? []), [items]);
    const outputTokensPerSecond = items?.findLast((item) => item.usage)?.outputTokensPerSecond;
    const engineState = useAgentEngine();
    const [draftBinding, setDraftBinding] = useState<CodexBinding>();
    const engineBinding = bindingFor(thread);
    const missingSession = useMissingSession(threadId, engineBinding);
    const nativeBinding = engineBinding.engineId === "codex" ? engineBinding : undefined;
    const codex = !thread && draftBinding && draftBinding.groupId === nativeBinding?.groupId ? draftBinding : nativeBinding;
    const settingsDisabled = busy || threadLocked || !ready || storageError || Boolean(saveError && pending.current?.write);
    const updateCodex = (patch: Partial<Pick<CodexBinding, "model" | "effort">>) => {
        if (!codex || settingsDisabled || agentRun(key)) return;
        const binding = { ...codex, ...patch };
        if (thread) useAgentChatStore.getState().updateThread(thread.id, { binding });
        else setDraftBinding(binding);
    };
    const model = thread?.items.length ? sessionModel(engineBinding, config.textModel) : config.textModel;
    const contextWindow = codex ? undefined : findGroupModel(config, model)?.model?.agentSettings?.contextWindow;

    useLayoutEffect(() => {
        pending.current = undefined;
        setNotice((current) => current?.threadId === draftThread ? current : undefined);
        setDraftBinding(undefined);
        setPrompt(transferred.current);
        transferred.current = "";
    }, [projectId, draftThread]);

    const send = () => {
        const history = useAgentChatStore.getState();
        if ((!prompt && !images.length) || busy || adding || !ready || agentRun(key) || history.receiving.has(threadId) || history.deletions.has(threadId) || history.activeThreadIds[projectId] !== threadId) return;
        const batch = capture();
        if (!batch) return;
        const previous = pending.current;
        const unchanged = previous?.item.text === prompt && previous.item.images?.length === images.length && images.every((image, index) => image.storageKey === previous.item.images![index].storageKey);
        const submission = unchanged ? previous : createChatSubmission(projectId, prompt, images, draftThread, previous);
        if (!thread && !submission.write) submission.codexBinding = codex;
        pending.current = submission;
        setNotice(undefined);
        void sendAgentMessage(projectId, prompt, { images, submission, signal: batch.signal, onSaved(state) {
            if (batch.signal.aborted || pending.current !== submission) return;
            pending.current = undefined;
            if (state === "previous") {
                setNotice({ threadId: draftThread, text: "上次消息已在原对话中保存，当前草稿仍在。请核对后再发送。" });
                return;
            }
            batch.received();
            setPrompt((value) => value === prompt ? "" : value);
            if (state === "advanced") setNotice({ threadId: submission.threadId, text: "消息已保存，对话已有后续内容，本次未再请求回复。" });
        }, onSaveError(error) {
            if (batch.signal.aborted || pending.current !== submission) return;
            if (error instanceof PluginError && error.code === "PLUGIN_CONFLICT") {
                pending.current = undefined;
                setNotice({ threadId: draftThread, text: "对话已更改，请核对聊天记录和草稿后重新发送。" });
            } else setNotice({ threadId: draftThread, text: "消息尚未确认保存。草稿已保留，请重试发送。" });
        } });
    };

    return (
        <>
            {!items?.length ? (
                <AgentEmptyChat title="描述你想在画布上完成的事情" prompts={starterPrompts} theme={theme} disabled={threadLocked} onSelect={setPrompt} />
            ) : <Conversation className="min-h-0 flex-1">
                <ConversationContent className="gap-5 px-5 py-5">
                    {items.map((item) => {
                        const card = item.role === "tool" ? delegationCard(item) : undefined;
                        return item.role === "tool" ? (
                            <Tool key={item.id} className="mb-0" title={item.text}>
                                <ToolHeader type={`tool-${item.toolName}`} state={item.status === "running" ? "input-available" : item.status === "failed" ? "output-error" : "output-available"} paused={card?.paused} title={card?.title ?? toolLabels[item.toolName!] ?? "画布操作"} />
                                <ToolContent>
                                    {item.toolInput !== undefined && item.toolInput !== null ? <ToolInput input={item.toolInput} /> : null}
                                    <ToolOutput output={item.toolOutput} />
                                </ToolContent>
                            </Tool>
                        ) : item.role === "user" ? (
                            <Message key={item.id} from="user" className="max-w-[85%]">
                                {item.images?.length ? <AgentChatImages key={`${projectId}:${threadId}`} images={item.images} activePreview={activeImagePreview} /> : null}
                                {item.text ? <MessageContent className="whitespace-pre-wrap break-words leading-7">{item.text}</MessageContent> : null}
                            </Message>
                        ) : item.role === "error" || item.role === "notice" ? (
                            <p key={item.id} role="status" className="text-sm leading-6" style={{ color: theme.node.muted }}>{item.text}</p>
                        ) : item.text ? (
                            <Message key={item.id} from="assistant" className="max-w-full">
                                <MessageResponse className="agent-streamdown" isAnimating={item.status === "running"} lineNumbers={false} controls={{ code: { copy: true, download: false }, table: { copy: true, download: false, fullscreen: false } }} translations={{ copyCode: "复制代码", copied: "已复制", copyLink: "复制链接" }}>{item.text}</MessageResponse>
                            </Message>
                        ) : null;
                    })}
                    {thinking ? <div role="status" aria-live="polite"><Shimmer className="text-sm">{compacting ? "正在压缩上下文…" : "正在思考…"}</Shimmer></div> : null}
                </ConversationContent>
                <ConversationScrollButton aria-label="回到最新消息" />
            </Conversation>}
            <div className="shrink-0 px-3 pb-3">
                {saveError || storageError ? <p role="alert" className="mb-2 text-xs" style={{ color: theme.node.muted }}>{saveError || "聊天记录暂时无法读取或保存，请检查存储后重试。"}{storageError && <Button type="button" variant="ghost" size="xs" onClick={() => void useAgentChatStore.getState().flush().catch((error) => console.error("[agent] retry chat storage", error))}>重试聊天记录</Button>}</p> : null}
                <AgentUsageBar theme={theme} usage={usage} outputTokensPerSecond={outputTokensPerSecond} contextTokens={thread?.contextTokens} contextWindow={contextWindow} />
                {imageError || adding ? <p role="status" className="mb-2 text-xs" style={{ color: theme.node.muted }}>{adding ? "正在添加图片…" : imageError}</p> : null}
                <AgentApprovals session={key} />
                {missingSession ? <div className="space-y-2 text-xs">本机无法恢复原生会话，历史记录可查看。
                    <Button variant="outline" size="sm" onClick={() => {
                        transferred.current = transcript(thread?.items ?? []);
                        useAgentChatStore.getState().createThread(projectId);
                    }}>基于此记录新建对话</Button></div> : <AgentComposer theme={theme} onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); event.stopPropagation(); } }} onDrop={(event) => { if (event.dataTransfer.files.length) { event.preventDefault(); event.stopPropagation(); void addImages(Array.from(event.dataTransfer.files)); } }} onPaste={(event) => { const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/")); if (files.length) { event.preventDefault(); event.stopPropagation(); void addImages(files); } }}>
                    {images.length ? <AgentChatImages key={`${projectId}:${threadId}`} images={images} activePreview={activeImagePreview} onRemove={removeImage} removeDisabled={saving} /> : null}
                    <AgentPrompt readOnly={threadLocked || saving} value={prompt} onChange={(event) => setPrompt(event.target.value)} onSend={send} />
                    <div key={draftThread} className={`${agentComposerToolbar} -mx-1`}>
                        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(event) => { void addImages(Array.from(event.target.files!)); event.target.value = ""; }} />
                        <Button type="button" variant="ghost" size="icon-sm" className="agent-panel-action" aria-label="添加参考图" title="添加参考图，也可粘贴或拖入" disabled={busy || threadLocked || adding || !ready || storageError} onClick={() => fileRef.current?.click()}><Upload className="size-4" /></Button>
                        {codex ? <Select value={codex.effort || "auto"} onValueChange={effort => updateCodex({ effort })} disabled={settingsDisabled}>
                            <SelectTrigger hideChevron aria-label="思考强度" title={`思考强度：${generationLevelLabels[codex.effort || "auto"]}`}
                                className="agent-panel-action size-8 shrink-0 justify-center border-0 p-0 dark:bg-transparent"><Settings2 className="size-4" /></SelectTrigger>
                            <SelectContent side="top" align="start" data-canvas-shortcuts-ignore>
                                <SelectGroup>
                                    <SelectLabel>思考强度</SelectLabel>
                                    {["auto", "low", "medium", "high", "xhigh"].map(value => <SelectItem key={value} value={value}>{generationLevelLabels[value]}</SelectItem>)}
                                </SelectGroup>
                            </SelectContent>
                        </Select> : <AgentChatSettings model={model} />}
                        <div className="min-w-0 flex-1">
                            {codex ? <ModelPickerControl className={modelTrigger} value={codex.model} options={nativeModelsFor(engineState, codex)} label={name => name}
                                disabled={settingsDisabled} triggerTitle={codex.model || undefined} onChange={model => updateCodex({ model })} unavailableLabel={`${codex.model}（当前不可用）`} />
                            : thread?.items.length && model ? <span className="block truncate text-xs" title="新建对话可更换模型">{modelOptionLabel(config, model)}</span>
                            : <ModelPicker config={config} capability="text" value={config.textModel} onChange={(model) => updateConfig("textModel", model)} className={modelTrigger} />}
                        </div>
                        <AgentSend key={actionKey} running={Boolean(localRun)} label={saving ? "取消发送" : localRun ? "停止回复" : saveError && pending.current ? "重试发送" : "发送消息"} disabled={!localRun && (busy || (!prompt && !images.length) || adding || !ready || threadLocked)} onClick={localRun ? () => {
                            const history = useAgentChatStore.getState();
                            if (agentRun(key) === localRun && history.activeThreadIds[projectId] === threadId && useAgentStore.getState().canvasContext?.snapshot.projectId === projectId) localRun.controller.abort();
                        } : send} />
                    </div>
                </AgentComposer>}
            </div>
        </>
    );
}
