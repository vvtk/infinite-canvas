import { resolveImageMentions } from "@workbench/lib/image-reference-prompt";
import { sketchupPrompts, forkSketchupModel } from "@workbench/services/create/sketchup";
import { getSessionSignal } from "@workbench/features/llmroam/session-context";
import { useMessageQueue, queueChoice, checkImages, verifyQueue } from "@workbench/components/agent/use-message-queue";
import { QueueBlocked, messageQueue } from "@workbench/stores/use-agent-queue";
import { cadPrompts, forkDrawing } from "@workbench/services/create/autocad";
import { withConversation } from "@infinite-canvas/plugin-sdk";
import { useChatSnapshot } from "@workbench/components/agent/use-chat-snapshot";
import { archiveAgent, nativeModelLabel } from "@workbench/services/agent/runtime";
import { useMissingSession } from "@workbench/components/agent/use-native-session";
import { CodexConfirmation } from "@workbench/components/agent/codex-confirmation";
import { CodexQuestions } from "@workbench/components/agent/codex-questions";
import { AgentApprovals } from "@workbench/components/agent/agent-approvals";
import { bindingFor, nativeModelsFor, sessionModel, setEngineOptions, useAgentEngine } from "@workbench/stores/use-agent-engine";
import { createKey, useAgentRuns, isAgentVisible, useVisibleAgent, startAgentRun, agentRun } from "@workbench/stores/use-agent-runs";
import { assignProject, ownerOf, useCreativeProjects, useProjectRuns } from "@workbench/stores/use-creative-project-store";
import { generationDefaults, useSystemChannelStore } from "@workbench/features/llmroam/system-channel";
import { subscribeCreateSessionsChanged } from "@workbench/lib/create-sessions-events";
import { ArrowLeft, History, Plus } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { saveAs } from "file-saver";
import mime from "mime";
import { toast } from "sonner";
import { useNavigate, useSearchParams } from "react-router-dom";

import type { CanvasAssetInput } from "@infinite-canvas/plugin-sdk";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { StoredOutputAudio, StoredOutputImage, StoredOutputVideo } from "@infinite-canvas/shared/sync-records";
import { GenerationWorkspaceSheet } from "@workbench/components/generation-history";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { ImagePreviewGroup } from "@workbench/components/ui/image-preview-group";
import { PromptSelectDialog } from "@workbench/components/prompts/prompt-select-dialog";
import { AssetPickerModal } from "@workbench/components/canvas/asset-picker-modal";
import { useGroupedImagePreview } from "@workbench/hooks/use-grouped-image-preview";
import { useReferenceImages } from "@workbench/hooks/use-reference-images";
import { useReferencePaste } from "@workbench/hooks/use-reference-paste";
import { useCreateGeneration } from "./use-create-generation";
import { isRuntimeOptionKey, type RuntimeOptions } from "./create-runtime-config";
import { deleteCreateSession } from "@workbench/services/create/sessions";
import { readGenerationRecords, submittingRecords } from "@workbench/services/generation-records";
import { storage } from "@workbench/services/storage/runtime";
import { readImageBlob } from "@workbench/services/image-storage";
import { readMediaBlob } from "@workbench/services/file-storage";
import { saveGeneratedAsset } from "@workbench/stores/use-asset-store";
import { useConfigStore, useEffectiveConfig, type AiConfig } from "@workbench/stores/use-config-store";
import { nanoid } from "nanoid";
import { nativeFileMode, type CodexSessionMode } from "@infinite-canvas/shared/agent-runtime";
import { useCodexMode } from "@workbench/components/agent/use-codex-mode";
import { documentDraft, historicalDocuments } from "@workbench/services/agent/documents";
import { takeCreateDraft } from "@workbench/services/create/draft";
import type { ReferenceImage } from "@workbench/types/image";
import { greeting } from "@workbench/lib/greeting";
import { createSessionId, createSessions, mergeSessions, sessionLogs, type AudioLog, type CreateKind, type CreateLog, type CreateMode, type ImageLog, type VideoLog } from "@workbench/services/create/logs";
import { BranchSource } from "@infinite-canvas/plugin-sdk/ui/agent-queue";
import { branchActions, branchHistory, createBranch } from "@workbench/services/agent/branch";
import { useThreads, saveAgentThread, agentSession, type CreateAgentItem } from "@workbench/services/create/agent-logs";
import type { ReasoningEffort } from "@infinite-canvas/shared/model-execution";
import { useCreateAgent } from "./use-create-agent";
import { generationImageId, generationImageNumber, referenceSource } from "./create-agent-images";
import { CreateAgentConversation } from "./components/create-agent-conversation";
import type { GenerationCardPatch } from "./components/create-agent-generation-card";
import { CreateComposer } from "./components/create-composer";
import { CreateEntry, type CreateEntryActions } from "./components/create-entry";
import { CreateHistory } from "./components/create-history";
import { useVideoSettings } from "@workbench/hooks/use-video-settings";

const PRESET_PROMPTS = [
    "画一张赛博朋克城市夜景海报，霓虹灯与雨后街道",
    "设计一张极简风格的音乐节海报，大面积留白",
    "生成一个 10 秒的产品展示短片，镜头缓慢推进",
    "写一段温暖自然的中文旁白，介绍一杯手冲咖啡",
    "为我的咖啡品牌设计一套视觉方案，先出 4 张方向图",
    "规划一个三幕短片的故事大纲和分镜清单",
];

export default function CreatePage() {
    const effectiveConfig = useEffectiveConfig();
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const [logs, setLogs] = useState<CreateLog[]>([]);
    const [activeSessionId, setActiveSessionId] = useState<string>(() => createSessionId());
    const [type, setType] = useState<CreateMode>("agent");
    const navigate = useNavigate();
    const nativeFile = type === "cad" || type === "sketchup";
    const agentMode = type === "agent" || nativeFile;
    const [prompt, setPrompt] = useState("");
    const [loaded, setLoaded] = useState(false);
    const [searchParams, setSearchParams] = useSearchParams();
    const sessionParam = searchParams.get("session");
    const draftProject = searchParams.get("project") ?? "";
    const projectsReady = useCreativeProjects(s => s.ready);
    const savedProject = useCreativeProjects(s => ownerOf(`session:${activeSessionId}`, s));
    const [binding, setBinding] = useState(false);
    const [draftModes, setDraftModes] = useState<Record<string, CodexSessionMode>>({});
    const [draftModels, setDraftModels] = useState<Record<string, string>>({});
    const submitting = useRef(false);
    const currentSession = useRef(activeSessionId);
    currentSession.current = activeSessionId;

    const promptParam = searchParams.get("prompt");
    const runParam = searchParams.get("run");
    const requestedType = searchParams.get("type");
    const homeAgent = useRef<string | undefined>(undefined);
    const appliedPrompt = useRef<string | null>(null);
    const [promptDialogOpen, setPromptDialogOpen] = useState(false);
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);
    const [historyOpen, setHistoryOpen] = useState(false);
    const feed = useRef<HTMLDivElement>(null);
    const followFeed = useRef(true);
    const touched = useRef(false);
    const pageSignal = useRef(new AbortController());
    const pageAbort = () => pageSignal.current.signal;
    // 切换会话只取消尚未写回的输入附件，不中断后台任务。
    const draftSignal = useRef(new AbortController());
    const draftAbort = () => draftSignal.current.signal;
    useLayoutEffect(() => {
        const controller = new AbortController();
        draftSignal.current = controller;
        return () => controller.abort();
    }, [activeSessionId]);
    const { preview, open: openPreview } = useGroupedImagePreview();

    const upsert = useCallback((log: CreateLog) => setLogs((items) => [log, ...items.filter((item) => item.id !== log.id)]), []);
    const update = useCallback((id: string, updater: (log: CreateLog) => CreateLog) => setLogs((items) => items.map((item) => item.id === id ? updater(item) : item)), []);
    const remove = useCallback((ids: string[]) => setLogs((items) => items.filter((item) => !ids.includes(item.id))), []);
    const systemPreferences = useSystemChannelStore();
    const [runtimeOptions, setRuntimeOptions] = useState<Record<string, RuntimeOptions>>({});
    const runtimeModel = (agentMode ? effectiveConfig.textModel : effectiveConfig[`${type}Model`]) || effectiveConfig.model;
    const generationConfig = useMemo(() => {
        let config = effectiveConfig;
        for (const capability of ["image", "video", "text", "audio"] as const) {
            const model = effectiveConfig[`${capability}Model`] || effectiveConfig.model;
            config = generationDefaults(config, model, capability);
        }
        return { ...config, ...runtimeOptions[runtimeModel] };
    }, [effectiveConfig, runtimeOptions, runtimeModel, systemPreferences]);
    const { settings } = useVideoSettings({ ...generationConfig, model: generationConfig.videoModel || generationConfig.model });
    const { references, setReferences, acceptReferences, addReferenceFiles, pasteReferenceImages, readReference } = useReferenceImages(type === "video" ? settings.maxImages : undefined, { documents: agentMode, registerAssets: true, creativeProjectId: savedProject?.id ?? draftProject });
    useReferencePaste((files) => void addReferenceFiles(files, draftAbort()), () => void pasteReferenceImages(draftAbort()), agentMode);
    const updateCreateConfig = useCallback(<K extends Exclude<keyof AiConfig, "channels">>(key: K, value: AiConfig[K]) => {
        if (isRuntimeOptionKey(key)) setRuntimeOptions((current) => ({ ...current, [runtimeModel]: { ...current[runtimeModel], [key]: value } }));
        else updateConfig(key, value);
    }, [runtimeModel, updateConfig]);
    const generation = useCreateGeneration({ upsert, update, remove }, pageSignal, generationConfig);
    const agent = useCreateAgent({ config: generationConfig, generation, openConfigDialog, activeSessionId });
    const agentThread = agent.threads.find((thread) => thread.id === activeSessionId);
    const promptReferences = useMemo(() => {
        if (!agentMode || !agentThread) return references;
        const history = historicalDocuments(agentThread.items, references.flatMap(ref => ref.document ?? []));
        return [...references, ...history.map(documentDraft)];
    }, [agentMode, agentThread?.items, references]);
    const agentSessions = useMemo(() => agent.threads.map(agentSession), [agent.threads]);
    const sessions = useMemo(() => mergeSessions(createSessions(logs), agentSessions), [logs, agentSessions]);
    const entries = useMemo(() => sessionLogs(logs, activeSessionId), [logs, activeSessionId]);
    const agentRunning = Boolean(agent.running);
    const questions = useAgentRuns(s => s.live[createKey(activeSessionId)]?.pendingQuestions?.[0]);
    const proposal = useAgentRuns(s => s.live[createKey(activeSessionId)]?.pendingPlan);
    useVisibleAgent(agentMode || agentRunning ? createKey(activeSessionId) : undefined);
    const engineState = useAgentEngine();
    const engineBinding = bindingFor(agentThread);
    const codexMode = useCodexMode(createKey(activeSessionId), activeSessionId, engineBinding.engineId === "codex" ? engineBinding : undefined, engineBinding.engineId === "codex" ? {
        resumeGoal: () => void agent.send(activeSessionId, "继续当前目标。", { references: [], logs: entries, visible: false, notice: "继续目标", resumeGoal: true }),
        interaction: agentThread ? engineBinding.interaction : draftModes[activeSessionId],
        choose(interaction) {
            if (agentThread || agentRunning) void agent.setInteraction(activeSessionId, interaction)?.catch(() => toast.error("模式未保存，请重试。"));
            else setDraftModes(current => ({ ...current, [activeSessionId]: interaction }));
        },
    } : undefined);
    const nativeModels = nativeModelsFor(engineState, engineBinding);
    const nativeModel = engineBinding.engineId === "codex" ? (agentThread ? engineBinding.model : draftModels[activeSessionId] || engineBinding.model) : undefined;
    const missingSession = useMissingSession(activeSessionId, engineBinding, agentRunning);
    const engineLabel = nativeModelLabel(engineBinding);
    const agentModel = sessionModel(engineBinding, effectiveConfig.textModel);
    const baseSnapshot = useChatSnapshot(createKey(activeSessionId), effectiveConfig, agentModel,
        engineBinding.engineId === "codex" ? { ...engineBinding, model: nativeModel ?? engineBinding.model } : undefined,
        agentThread?.items, agentThread?.contextTokens);
    const running = useProjectRuns(s => Boolean(s[`session:${activeSessionId}`])) || agentRunning
        || Boolean(agentThread?.items.some(item => item.role === "tool" && item.status === "generating"));

    const blank = !agentThread && !entries.length;
    const creativeProjectId = savedProject?.id ?? (blank ? draftProject : "");
    const blocked = binding || !loaded || !agent.ready || !projectsReady || Boolean(sessionParam && sessionParam !== activeSessionId);
    const chooseProject = (next: string) => {
        setSearchParams({ session: activeSessionId, ...(blank && next ? { project: next } : {}) }, { replace: true });
    };

    const applySessionMode = useCallback((id: string) => {
        const thread = agent.threads.find(item => item.id === id);
        if (thread) setType(nativeFileMode(thread) ?? "agent");
        else {
            const target = sessionLogs(logs, id)[0];
            if (target) setType(target.kind);
        }
    }, [agent.threads, logs]);

    useLayoutEffect(() => {
        const controller = new AbortController();
        pageSignal.current = controller;
        return () => controller.abort();
    }, []);

    useEffect(() => {
        const pending = takeCreateDraft();
        if (!pending) return;
        if (pending.creativeProjectId && pending.creativeProjectId !== draftProject) return;
        const id = pending.agentSessionId ?? activeSessionId;
        if (pending.agentSessionId) {
            homeAgent.current = id;
            setActiveSessionId(id);
        }
        if (pending.type) setType(pending.type);
        if (pending.prompt) setPrompt(pending.prompt);
        const interaction = pending.interaction;
        if (interaction) setDraftModes(current => ({ ...current, [id]: interaction }));
        const model = pending.nativeModel;
        if (model) setDraftModels(current => ({ ...current, [id]: model }));
        setReferences(pending.references);
        // 首页带入的草稿只消费一次。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (!loaded || !projectsReady) return;
        for (const log of logs) generation.resume(log);
    }, [loaded, projectsReady]);

    useEffect(() => { followFeed.current = true; }, [activeSessionId, proposal, questions?.id]);
    useEffect(() => {
        if (!agentThread) feed.current?.scrollTo({ top: feed.current.scrollHeight, behavior: "smooth" });
        else if (feed.current && followFeed.current) feed.current.scrollTop = feed.current.scrollHeight;
    }, [activeSessionId, entries.length, agentThread?.updatedAt, proposal, questions?.id, questions?.index]);

    useEffect(() => {
        let controller = new AbortController();
        const refresh = () => {
            controller.abort();
            controller = new AbortController();
            const active = controller;
            void Promise.all([
                readGenerationRecords<ImageLog>("image", controller.signal),
                readGenerationRecords<VideoLog>("video", controller.signal),
                readGenerationRecords<AudioLog>("audio", controller.signal),
            ]).then(([images, videos, audios]) => {
                if (active.signal.aborted) return;
                const merged: CreateLog[] = [
                    ...images.map((log) => ({ ...log, kind: "image" as const })),
                    ...videos.map((log) => ({ ...log, kind: "video" as const })),
                    ...audios.map((log) => ({ ...log, kind: "audio" as const })),
                ];
                setLogs((current) => {
                    const next = new Map<string, CreateLog>();
                    for (const log of merged) next.set(log.id, log);
                    for (const log of current) if (submittingRecords.has(log.id)) next.set(log.id, log);
                    return [...next.values()];
                });
                setLoaded(true);
            }).catch((error) => {
                if (active.signal.aborted) return;
                console.error("[create] read records", error);
                toast.error("暂时无法读取创作记录。", workbenchMessageOptions.error);
                setLoaded(true);
            });
        };
        refresh();
        const unsubscribe = subscribeCreateSessionsChanged(refresh);
        return () => { unsubscribe(); controller.abort(); };
    }, []);

    useEffect(() => {
        if (!promptParam) { appliedPrompt.current = null; return; }
        if (appliedPrompt.current === promptParam) return;
        appliedPrompt.current = promptParam;
        setPrompt(promptParam);
        if (requestedType === "agent" || requestedType === "image" || requestedType === "video" || requestedType === "audio") setType(requestedType);
        const next = new URLSearchParams(searchParams);
        next.delete("prompt");
        next.delete("type");
        if (!next.has("session")) {
            touched.current = true;
            next.set("session", activeSessionId);
        }
        setSearchParams(next, { replace: true });
        // 首页提交的提示词只消费一次，避免刷新后覆盖当前输入。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [promptParam]);

    useEffect(() => {
        if (sessionParam || promptParam || runParam) return;
        const id = createSessionId();
        setActiveSessionId(id);
        setType(requestedType === "sketchup" && window.canvasDesktop?.sketchup ? "sketchup" : requestedType === "cad" && window.canvasDesktop?.autocad ? "cad" : requestedType === "video" ? "video" : "agent");
        setSearchParams({ session: id, ...(draftProject ? { project: draftProject } : {}) }, { replace: true });
        // 创作页没有指定对话时始终从空白对话开始，不自动打开最近记录。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sessionParam, promptParam, runParam, requestedType]);

    useEffect(() => {
        if (!sessionParam || !loaded || !agent.ready || sessionParam === activeSessionId) return;
        touched.current = true;
        preview?.close();
        restoreBranchDraft(sessionParam);
        setActiveSessionId(sessionParam);
        applySessionMode(sessionParam);
        // 侧栏切换对话时只按地址中的会话加载，不重新挑选最近记录。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sessionParam, loaded, agent.ready, activeSessionId, applySessionMode]);

    const runGeneration = async (kind: CreateKind, text: string, onStarted?: () => void) => {
        touched.current = true;
        const options = { prompt: text, sessionId: activeSessionId, references: kind === "audio" ? [] : references.filter(ref => !ref.document), onStarted };
        if (kind === "image") await generation.generateImage(options);
        else if (kind === "video") await generation.generateVideo(options);
        else await generation.generateAudio(options);
    };

    const changeGenerationCard = (itemId: string, patch: GenerationCardPatch) => {
        if (!agentThread || agentRunning) return;
        agent.patchItem(agentThread.id, itemId, (item) => item.role === "tool" && item.status === "waiting" ? { ...item, ...patch } : item);
    };

    const waitingCard = (id: string) => useThreads.getState().threads.find(thread => thread.id === agentThread?.id)?.items
        .some(item => item.id === id && item.role === "tool" && item.status === "waiting");
    const confirmAgentGeneration = async (item: Extract<CreateAgentItem, { role: "tool" }>, overrides: Partial<AiConfig>) => {
        if (!agentThread || agentRunning || item.status !== "waiting") return;
        const input = item.input && typeof item.input === "object" && "prompt" in item.input ? (item.input as { prompt?: unknown }).prompt : "";
        const text = typeof input === "string" ? input.trim() : "";
        if (!text) return;
        const kind = item.toolName === "generate_video" ? "video" : item.toolName === "generate_audio" ? "audio" : "image";
        touched.current = true;
        const patch = (updater: (current: Extract<CreateAgentItem, { role: "tool" }>) => Extract<CreateAgentItem, { role: "tool" }>) => agent.patchItem(agentThread.id, item.id, (current) => current.role === "tool" ? updater(current) : current);
        if (agentRun(createKey(agentThread.id)) || !waitingCard(item.id)) return;
        const run = startAgentRun({ threadId: agentThread.id }, agentThread.title);
        const signal = run.controller.signal;
        if (item.goalCard && engineBinding.engineId === "codex" && engineBinding.interaction?.mode === "goal") {
            const goal = engineBinding.interaction;
            if (goal.waitingIds?.includes(item.id)) run.pauseGoal = async () => {
                run.goalOutcome = "目标已暂停";
                await agent.setInteraction(agentThread.id, { ...goal, status: "paused" });
            };
        }
        let logId: string | undefined;
        const options = {
            prompt: text, sessionId: agentThread.id, signal, references: kind === "audio" ? [] : item.references ?? [], overrides,
            onLog: (log: CreateLog) => { logId = log.id; patch((current) => ({ ...current, logId: log.id })); },
        };
        try {
            await patch(current => ({ ...current, status: "generating" }));
            const missing = await Promise.all(options.references.map(async (reference) => {
                if (!reference.storageKey) return null;
                try { await readReference(reference, signal); return null; }
                catch { signal.throwIfAborted(); return reference.name; }
            }));
            signal.throwIfAborted();
            const names = missing.filter(Boolean);
            if (names.length) {
                patch((current) => ({ ...current, status: "waiting" }));
                if (isAgentVisible(run.key)) toast.error(`参考图无法读取：${names.join("、")}。请移除后选择其他图片。`, workbenchMessageOptions.error);
                return;
            }
            if (kind === "image") await generation.generateImage(options);
            else if (kind === "video") await generation.generateVideo(options);
            else await generation.generateAudio(options);
            if (!logId) {
                patch((current) => ({ ...current, status: "waiting" }));
                return;
            }
            const stored = signal.aborted ? null : kind === "image" ? await storage.imageRecords.getItem<ImageLog>(logId)
                : kind === "video" ? await storage.videoRecords.getItem<VideoLog>(logId)
                    : await storage.audioRecords.getItem<AudioLog>(logId);
            const label = kind === "image" ? "图片" : kind === "video" ? "视频" : "音频";
            const imageLog = stored as ImageLog | null;
            const videoLog = stored as VideoLog | null;
            const audioLog = stored as AudioLog | null;
            const completed = kind === "image" ? Boolean(imageLog?.images.length) : kind === "video" ? Boolean(videoLog?.video) : Boolean(audioLog?.audio);
            const failureMessage = kind === "image"
                ? imageLog?.slots.flatMap((slot) => slot.error ? [slot.error] : [])[0]
                : kind === "video" ? videoLog?.error : audioLog?.error;
            const failed = kind === "image" ? imageLog?.status === "failed" || (Boolean(failureMessage) && !imageLog?.images.length) : videoLog?.status === "failed" || audioLog?.status === "failed";
            // 先把卡片状态落盘，再启动续跑；续跑会以当前会话为快照，晚到的状态更新会被旧快照覆盖。
            if (!signal.aborted && (completed || failed)) {
                const results = kind === "image" && imageLog ? imageLog.images.map((image, index) => ({
                    id: generationImageId(imageLog.id, image.id), number: generationImageNumber(imageLog, image.id, index),
                })) : [];
                const resultNote = results.length ? `本批生成图：${JSON.stringify(results)}。需要查看内容时调用 view_session_image。` : "";
                const note = completed
                    ? `用户已确认并完成了这次${label}生成，结果已写入创作记录。${resultNote}请继续执行规划中的后续步骤；需要继续生成时直接创建新的待确认卡片。`
                    : `用户确认了这次${label}生成，但生成失败了${failureMessage ? `：${failureMessage}` : ""}。请向用户说明原因并给出可执行的下一步（调整参数、更换模型或重试）；需要重试时重新创建待确认卡片，不要声称已经生成。`;
                await patch(current => ({ ...current, status: completed ? "done" : "failed", resultNote: item.goalCard ? note : undefined }));
                signal.throwIfAborted();
                const logs = stored ? [...entries.filter((entry) => entry.id !== logId), { ...stored, kind } as CreateLog] : entries;
                if (!completed || failed) run.outcome = "failed";
                run.finish(agentThread.items.some(other => other.id !== item.id && other.role === "tool" && other.status === "waiting") ? "待确认" : "运行中");
                void agent.continueGeneration(agentThread.id, item.id, note, { references: [], logs });
            } else await patch(current => ({ ...current, status: "failed", resultNote: "生成已中断或未取得结果，不要声称成功。" }));
        } catch (error) {
            console.error("[create-agent] confirm generation", error);
            await patch(current => ({ ...current, status: "failed", resultNote: "生成或记录保存失败，请核对结果，不要重复生成。" }))?.catch(() => toast.error("生成状态未保存"));
        } finally {
            run.finish("失败");
        }
    };

    const rejectAgentGeneration = async (item: Extract<CreateAgentItem, { role: "tool" }>) => {
        if (!agentThread) return;
        const patch = (updater: (current: Extract<CreateAgentItem, { role: "tool" }>) => Extract<CreateAgentItem, { role: "tool" }>) => agent.patchItem(agentThread.id, item.id, (current) => current.role === "tool" ? updater(current) : current);
        if (agentRun(createKey(agentThread.id)) || !waitingCard(item.id)) return;
        const note = item.goalCard ? "用户已拒绝这次生成，未生成任何内容。不要再次创建相同的付费任务。" : "用户拒绝了这个生成卡片，没有生成任何内容。请根据用户意图调整提示词、参数或方式；需要时可以重新创建待确认卡片，或先询问用户。";
        messageQueue(createKey(agentThread.id)).pause("已拒绝生成，请核对后继续队列。");
        // 先写入拒绝状态，避免续跑用旧快照把卡片覆盖回待确认。
        try { await patch(current => ({ ...current, status: "rejected", resultNote: item.goalCard ? note : undefined })); }
        catch { toast.error("拒绝状态未保存，未继续执行。"); return; }
        void agent.continueGeneration(agentThread.id, item.id, note, { references: [], logs: entries });
    };

    // 发送成功后输入框整体清空；本次生成使用清空前的参考图。
    const clearComposer = () => {
        setPrompt("");
        setReferences([]);
    };

    const nextMode = useAgentRuns(s => s.live[createKey(activeSessionId)]?.nextMode);
    const queue = useMessageQueue(createKey(activeSessionId), {
        surface: "create", sessionId: activeSessionId, projectId: savedProject?.id, pendingFile: agentThread?.pendingFile, drawingId: agentThread?.sketchup?.id ?? agentThread?.cad?.id,
    }, queueChoice(engineBinding, agentModel, nextMode?.mode === "none" ? undefined : nextMode?.mode), async (queued, saved) => {
        const id = queued.target.sessionId;
        const signal = getSessionSignal();
        const [images, videos, audio] = await Promise.all([
            readGenerationRecords<ImageLog>("image", signal), readGenerationRecords<VideoLog>("video", signal), readGenerationRecords<AudioLog>("audio", signal),
        ]);
        const logs = sessionLogs([...images.map(log => ({ ...log, kind: "image" as const })), ...videos.map(log => ({ ...log, kind: "video" as const })),
            ...audio.map(log => ({ ...log, kind: "audio" as const }))], id);
        const refs = queued.draft.references as ReferenceImage[];
        await checkImages(refs.filter(ref => !ref.document));
        signal.throwIfAborted();
        const current = useThreads.getState().threads.find(t => t.id === id);
        if (activeSessionId !== id || !current || current.items.some(i => i.id === queued.id || i.role === "tool" && ["waiting", "generating"].includes(i.status))) throw new QueueBlocked("请先核对原任务及生成卡片。");
        verifyQueue(queued, bindingFor(current), current);
        await agent.send(id, queued.draft.text, { references: refs, logs, queued, saved,
            mentionDraft: typeof queued.draft.mentionDraft === "string" ? queued.draft.mentionDraft : undefined,
            model: queued.selection.engine === "codex" ? queued.selection.model : undefined });
    }, {
        recorded: id => !!useThreads.getState().threads.find(t => t.id === activeSessionId)?.items.some(i => i.id === id && i.role === "user"),
        draft: { text: prompt, references },
        snapshot() {
            const text = resolveImageMentions(prompt, promptReferences);
            return { text, mentionDraft: text !== prompt ? prompt : undefined,
                references: references.map(({ id, name, type, storageKey, document }) => ({ id, name, type, storageKey, document })) };
        },
        disabled: blocked || (!prompt.trim() && !references.length) || !!questions || !!proposal,
        restore(draft) { if (currentSession.current === activeSessionId) { setPrompt(typeof draft.mentionDraft === "string" ? draft.mentionDraft : draft.text); setReferences(draft.references as ReferenceImage[]); } },
        clear() {
            if (currentSession.current !== activeSessionId) return;
            setPrompt(value => value === prompt ? "" : value);
            setReferences(value => value === references ? [] : value);
        },
    });
    const snapshot = withConversation(baseSnapshot, queue, agentThread?.origin);
    const queueSend = agentMode && (agentRunning || !!queue.items.length || !!agentThread?.items.some(i => i.role === "tool" && ["waiting", "generating"].includes(i.status)));
    const generate = async () => {
        if (queueSend) return queue.submit();
        if ((!prompt.trim() && !(agentMode && references.length)) || running || blocked || submitting.current) return;
        let text = prompt;
        if (agentMode) {
            try { text = resolveImageMentions(prompt, promptReferences); }
            catch (error) { toast.error((error as Error).message); return; }
        }
        const fileMode = nativeFile ? type : undefined;
        if (!blank && nativeFileMode(agentThread) !== fileMode) return;
        if (blank && creativeProjectId && !savedProject) {
            submitting.current = true;
            setBinding(true);
            try {
                await assignProject(`session:${activeSessionId}`, creativeProjectId);
                if (pageAbort().aborted || activeSessionId !== currentSession.current) return;
                setSearchParams({ session: activeSessionId }, { replace: true });
            } catch {
                toast.error("项目归属未保存，请重新选择项目或重试。");
                return;
            } finally {
                submitting.current = false;
                setBinding(false);
            }
        }
        if (agentMode) {
            touched.current = true;
            const sent = references;
            void agent.send(activeSessionId, text, { mentionDraft: text !== prompt ? prompt : undefined, pendingFile: fileMode, references: sent, logs: entries, interaction: codexMode?.interaction, model: nativeModel, accepted() {
                if (currentSession.current !== activeSessionId) return;
                setPrompt(value => value === prompt ? "" : value);
                setReferences(value => value === sent ? [] : value);
            } });
            return;
        }
        void runGeneration(type, prompt, clearComposer);
    };

    const autoRun = useRef(false);
    useEffect(() => {
        if (!runParam || autoRun.current || blocked || (!prompt && !(agentMode && references.length)) || promptParam) return;
        // 只有首页在内存里交接的本次发送可以自动启动 Agent，不能通过链接调用已授权会话。
        if (agentMode && homeAgent.current !== activeSessionId) return;
        autoRun.current = true;
        const next = new URLSearchParams(searchParams);
        next.delete("run");
        if (!next.has("session")) next.set("session", activeSessionId);
        next.delete("type");
        setSearchParams(next, { replace: true });
        generate();
        // 首页发送后直接提交，只执行一次。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [runParam, blocked, promptParam, prompt, agentMode, references, activeSessionId]);

    const saveImage = async (log: ImageLog, image: StoredOutputImage) => {
        try {
            const saved = await saveGeneratedAsset({
                kind: "image", title: log.title || "生成结果", coverUrl: "", source: "创作",
                data: { dataUrl: image.dataUrl, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType },
                metadata: { source: "create-page", prompt: log.prompt },
            });
            if (saved) toast.success("已加入我的资产", workbenchMessageOptions.success);
            else toast.error("资产已发生变化，请重新确认。", workbenchMessageOptions.error);
        } catch {
            toast.error("图片尚未保存到我的资产，请重试。", workbenchMessageOptions.error);
        }
    };

    const saveVideo = async (log: VideoLog, video: StoredOutputVideo) => {
        try {
            const saved = await saveGeneratedAsset({
                kind: "video", title: log.title || "生成视频", coverUrl: "", source: "创作",
                data: { url: video.url, storageKey: video.storageKey, width: video.width, height: video.height, bytes: video.bytes, mimeType: video.mimeType },
                metadata: { source: "create-page", prompt: log.prompt },
            });
            if (saved) toast.success("已加入我的资产", workbenchMessageOptions.success);
            else toast.error("资产已发生变化，请重新确认。", workbenchMessageOptions.error);
        } catch {
            toast.error("视频尚未保存到我的资产，请重试。", workbenchMessageOptions.error);
        }
    };

    const downloadImage = async (image: StoredOutputImage) => {
        const signal = pageAbort();
        try {
            const blob = await readImageBlob(image.storageKey, image.dataUrl, { signal });
            signal.throwIfAborted();
            saveAs(blob, `image-${image.id.slice(0, 8)}.png`);
        } catch {
            if (!signal.aborted) toast.error("图片暂时无法下载，请重试。", workbenchMessageOptions.error);
        }
    };

    const downloadAudio = async (audio: StoredOutputAudio) => {
        const signal = pageAbort();
        try {
            const blob = await readMediaBlob(audio.storageKey, audio.url, { signal });
            signal.throwIfAborted();
            const extension = mime.getExtension(blob.type || audio.mimeType) || "mp3";
            saveAs(blob, `audio-${audio.id.slice(0, 8)}.${extension}`);
        } catch {
            if (!signal.aborted) toast.error("音频暂时无法下载，请重试。", workbenchMessageOptions.error);
        }
    };

    const downloadVideo = async (video: StoredOutputVideo) => {
        const signal = pageAbort();
        try {
            const blob = await readMediaBlob(video.storageKey, video.url, { signal });
            signal.throwIfAborted();
            const extension = mime.getExtension(blob.type || video.mimeType);
            saveAs(blob, extension ? `video-${video.id.slice(0, 8)}.${extension}` : "video");
        } catch {
            if (!signal.aborted) toast.error("视频暂时无法下载，请重试。", workbenchMessageOptions.error);
        }
    };

    const addReference = async (image: StoredOutputImage) => {
        const accepted = await acceptReferences([{ id: nanoid(), name: "生成结果.png", type: image.mimeType || "image/png", dataUrl: image.dataUrl, storageKey: image.storageKey }], draftAbort(), "append");
        if (accepted) toast.success("已加入参考图", workbenchMessageOptions.success);
    };

    const insertPickedAsset = async (payload: CanvasAssetInput) => {
        if (activeSessionId !== currentSession.current) return;
        if (payload.kind === "text") setPrompt(payload.content);
        else if (payload.kind === "image") await acceptReferences([{ id: nanoid(), name: payload.title, type: payload.mimeType, dataUrl: payload.url, storageKey: payload.storageKey }], draftAbort(), "append");
        else toast.warning("创作页只能使用文本或图片资产。", workbenchMessageOptions.warning);
    };

    const reuse = async (log: CreateLog) => {
        setType(log.kind);
        setPrompt(log.prompt);
        await acceptReferences(log.references, draftAbort(), "replace");
    };

    const regenerate = async (log: CreateLog) => {
        if (running) return;
        touched.current = true;
        setType(log.kind);
        setPrompt(log.prompt);
        if (log.kind === "image") await generation.generateImage({ prompt: log.prompt, sessionId: activeSessionId, references: log.references });
        else if (log.kind === "video") await generation.generateVideo({ prompt: log.prompt, sessionId: activeSessionId, references: log.references });
        else await generation.generateAudio({ prompt: log.prompt, sessionId: activeSessionId, references: [] });
    };

    const createSession = (keepDraft = false) => {
        touched.current = true;
        preview?.close();
        const id = createSessionId();
        if (agentThread) branchDrafts.current.set(activeSessionId, latestDraft.current);
        setActiveSessionId(id);
        if (!keepDraft) clearComposer();
        setSearchParams({ session: id, ...(creativeProjectId ? { project: creativeProjectId } : {}) }, { replace: true });
    };

    const branchDrafts = useRef(new Map<string, { text: string; references: ReferenceImage[] }>());
    const latestDraft = useRef({ text: prompt, references });
    latestDraft.current = { text: prompt, references };
    const restoreBranchDraft = (id: string) => {
        const source = currentSession.current;
        if (id === source) return;
        const draft = branchDrafts.current.get(id);
        // 首页带入的草稿没有源对话，不能在首次解析地址时清空。
        if (!agentThread && !draft) return;
        if (agentThread) branchDrafts.current.set(source, latestDraft.current);
        setPrompt(draft?.text ?? "");
        setReferences(draft?.references ?? []);
        branchDrafts.current.delete(id);
    };
    const openSession = (id: string) => {
        restoreBranchDraft(id);
        touched.current = true;
        preview?.close();
        setActiveSessionId(id);
        applySessionMode(id);
        setSearchParams({ session: id }, { replace: true });
    };

    const history = branchActions(agentThread?.items ?? [], !missingSession && engineBinding.engineId === "codex" && !!engineBinding.nativeThreadId, (user, items, position, native) => {
        if (!agentThread || user.role !== "user") return;
        void createBranch({ key: createKey(agentThread.id), sessionId: agentThread.id, title: agentThread.title, binding: engineBinding,
            roundId: user.id, position, native, cad: !!agentThread.cad, sketchup: !!agentThread.sketchup, session: id => id,
            valid: () => useThreads.getState().threads.includes(agentThread) && !agentThread.items.some(i => i.role === "tool" && ["waiting", "running", "generating"].includes(i.status)),
            async save(id, binding, origin) {
                const now = Date.now();
                const cad = agentThread.cad && await forkDrawing(agentThread.id, agentThread.cad.id, id, pageAbort());
                const sketchup = agentThread.sketchup && await forkSketchupModel(agentThread.id, agentThread.sketchup.id, id, pageAbort());
                const target = { id, cad, sketchup, pendingFile: agentThread.pendingFile, title: `${agentThread.title} · 分支`, createdAt: now, updatedAt: now, origin, ...branchHistory(items, agentThread.messages, binding, position === "before" ? user.round : undefined) };
                await saveAgentThread(target);
                useThreads.setState(s => ({ threads: [target, ...s.threads.filter(t => t.id !== id)] }));
                branchDrafts.current.set(id, position === "before" ? { text: user.mentionDraft ?? user.text, references: [...user.references ?? [], ...(user.documents ?? []).map(documentDraft)] } : { text: "", references: [] });
                if (currentSession.current !== agentThread.id || pageAbort().aborted) return;
                openSession(id);
                setType(nativeFileMode(target) ?? "agent");
            },
        });
    });
    const deleteSession = async (id: string) => {
        if (useProjectRuns.getState()[`session:${id}`]) { toast.error("请先停止当前任务"); return false; }
        const binding = useThreads.getState().threads.find(thread => thread.id === id)?.binding;
        try {
            await deleteCreateSession(id);
            archiveAgent(id, binding);
            if (!pageAbort().aborted && currentSession.current === id) createSession();
            branchDrafts.current.delete(id);
            return true;
        } catch (error) {
            console.error("[create] delete session", error);
            toast.error("对话或消息队列未能删除，请稍后重试。", workbenchMessageOptions.error);
            return false;
        }
    };

    const actions: CreateEntryActions = {
        signal: pageSignal.current.signal,
        onPreviewImage: (image, images = [image]) => {
            // 预览覆盖当前会话的全部生成图片，单张结果也能继续看上一张或下一张。
            const sessionImages = sessionLogs(logs, activeSessionId).flatMap((log) => log.kind === "image" ? log.images : []);
            const list = sessionImages.length ? sessionImages : images.length ? images : [image];
            const index = Math.max(0, list.findIndex((item) => item.id === image.id));
            void openPreview(list.map((item, order) => ({ id: `result:${item.id}`, alt: `生成结果 ${order + 1}`, storageKey: item.storageKey, url: item.dataUrl, signal: pageAbort() })), index);
        },
        onPreviewReference: (reference, references = [reference]) => {
            const list = references.length ? references : [reference];
            const index = Math.max(0, list.findIndex((item) => item.id === reference.id));
            void openPreview(list.map((item, order) => ({ id: `log-reference:${item.id}`, alt: `参考图 ${order + 1}`, storageKey: item.storageKey, url: item.url || item.dataUrl, signal: pageAbort() })), index);
        },
        onUseReference: reference => {
            const duplicate = (item: ReferenceImage) => item.id === reference.id || referenceSource(item) === referenceSource(reference);
            if (references.some(duplicate)) {
                toast.info("这张图片已在参考图中");
                return;
            }
            void acceptReferences([reference], draftAbort(), "append", references).then(accepted => {
                if (accepted) toast.success("已加入参考图", workbenchMessageOptions.success);
            });
        },
        onDownloadReference: async reference => {
            const signal = pageAbort();
            try {
                const blob = await readReference(reference, signal);
                signal.throwIfAborted();
                const type = blob.type.startsWith("image/") ? blob.type : reference.type;
                const extension = mime.getExtension(type);
                const name = reference.name || "图片";
                const base = mime.getType(name)?.startsWith("image/") ? name.replace(/\.[^.]+$/, "") : name;
                saveAs(blob, extension && mime.getType(name) !== type ? `${base}.${extension}` : name);
            } catch {
                if (!signal.aborted) toast.error("图片暂时无法读取", workbenchMessageOptions.error);
            }
        },
        onAddReference: addReference,
        onSaveImage: saveImage,
        onDownloadImage: downloadImage,
        onSaveVideo: saveVideo,
        onDownloadVideo: downloadVideo,
        onDownloadAudio: downloadAudio,
        onReuse: (log) => void reuse(log),
        onRegenerate: (log) => void regenerate(log),
        onWaitVideo: (log) => generation.waitVideoResult(log),
    };

    const session = sessions.find((item) => item.id === activeSessionId);
    const modelOrigin = agentThread?.sketchup?.origin ?? (agentThread?.pendingFile === "sketchup" ? agentThread.pendingOrigin : undefined);
    const drawingOrigin = agentThread?.cad?.origin ?? (agentThread?.pendingFile === "cad" ? agentThread.pendingOrigin : undefined);
    const composerProps = {
        permissionSession: createKey(activeSessionId),
        queue: queueSend ? queue : undefined,
        commands: {
            codexMode, queue, fork: history.fork,
            groupId: engineBinding.engineId === "codex" ? engineBinding.groupId : undefined,
            create: blocked ? undefined : () => createSession(true),
            recent: { threads: agent.ready ? agentSessions : undefined, failed: agent.historyError, activeId: activeSessionId, choose: openSession },
            compact: agentThread && !blocked && !running && !missingSession ? () => void agent.compact(agentThread) : undefined,
            snapshot,
        },
        engineLabel,
        nativeModel,
        nativeModels,
        agentReasoningEffort: engineBinding.engineId === "codex" ? engineBinding.effort as ReasoningEffort : undefined,
        onAgentReasoningChange: (effort: ReasoningEffort) => {
            if (agentThread) {
                setBinding(true);
                void agent.setEffort(activeSessionId, effort).catch(() => toast.error("思考强度未保存，请重试。"))
                    .finally(() => setBinding(false));
            } else {
                void setEngineOptions({ effort }).catch(() => toast.error("思考强度未保存，请重试。"));
            }
        },
        onNativeModelChange: (model: string) => {
            if (!agentThread) {
                setDraftModels(current => ({ ...current, [activeSessionId]: model }));
                return;
            }
            setBinding(true);
            void agent.setModel(activeSessionId, model).catch(() => toast.error("模型选择未保存，请重试。")).finally(() => setBinding(false));
        },
        boundModel: agentThread && (!agentThread.cad && !agentThread.sketchup || agentThread.items.some(item => item.role === "user")) ? agentModel : undefined,
        projectId: creativeProjectId,
        sessionId: blank && !savedProject ? undefined : activeSessionId,
        onProjectChange: chooseProject,
        blocked,
        type,
        onCadOpen: (id: string) => {
            if (currentSession.current !== activeSessionId) return;
            if (agentThread?.sketchup) branchDrafts.current.set(activeSessionId, latestDraft.current);
            setActiveSessionId(id);
            setSearchParams({ session: id }, { replace: true });
        },
        onTypeChange: (next: CreateMode) => {
            if (!blank && (nativeFile || next === "cad" || next === "sketchup")) createSession(true);
            setType(next);
        },
        prompt,
        onPromptChange: setPrompt,
        references, promptReferences,
        running,
        config: generationConfig,
        updateConfig: updateCreateConfig,
        onGenerate: generate,
        onAddFiles: (files: File[]) => void addReferenceFiles(files, draftAbort()),
        onRemoveReference: (id: string) => setReferences((items) => items.filter((item) => item.id !== id)),
        onPreviewReference: (item: ReferenceImage, items: ReferenceImage[] = references) => {
            const list = items.length ? items : [item];
            const index = Math.max(0, list.findIndex((reference) => reference.id === item.id));
            void openPreview(list.map((reference, order) => ({
                id: `reference:${reference.id}`,
                alt: `参考图 ${order + 1}`,
                storageKey: reference.storageKey,
                url: reference.url || reference.dataUrl,
                signal: pageAbort(),
                read: (signal: AbortSignal) => readReference(reference, signal),
            })), index);
        },
        onOpenPrompts: () => setPromptDialogOpen(true),
        onOpenAssets: () => setAssetPickerOpen(true),
        openConfigDialog,
        onStop: agentRunning ? agent.stop : undefined,
    };
    const sessionMode = nativeFileMode(agentThread);
    const composer = sessionMode === "sketchup" && !window.canvasDesktop?.sketchup ? <p className="p-4 text-center text-sm text-muted-foreground">请使用 Windows 或 macOS 桌面版继续 SketchUp 对话</p> : sessionMode === "cad" && !window.canvasDesktop?.autocad ? <p className="p-4 text-center text-sm text-muted-foreground">请使用 Windows 或 macOS 桌面版继续 CAD 对话</p> : missingSession && agentMode ? <div className="space-x-2 p-3 text-sm">本机无法恢复原生会话，历史记录可查看。
        <Button variant="outline" onClick={history.record}>基于此记录新建对话</Button>
    </div> : <CreateComposer key={activeSessionId} {...composerProps} />;

    return (
        <main className="flex h-full min-w-0 overflow-hidden bg-background text-foreground">
            <section data-agent-conversation className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background bg-[radial-gradient(#e5e7eb_1px,transparent_1px)] [background-size:16px_16px] dark:bg-[radial-gradient(rgba(245,245,244,.16)_1px,transparent_1px)]">
                {blank ? <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center-safe overflow-y-auto px-3 py-12 sm:px-6">
                    <Button type="button" variant="ghost" size="sm" className="absolute right-4 top-4 lg:hidden" onClick={() => setHistoryOpen(true)}><History data-icon="inline-start" />创作记录</Button>
                    <h2 className="text-balance text-center text-3xl font-semibold tracking-tight sm:text-[38px]">{greeting()}，今天想要创作什么？</h2>
                    <div className="mt-6 flex w-full max-w-[900px] flex-wrap items-center justify-center gap-2">
                        {(type === "cad" ? cadPrompts : type === "sketchup" ? sketchupPrompts : PRESET_PROMPTS).map((preset) => (
                            <button key={preset} type="button" title="点击填入输入框" aria-label={`填入提示词：${preset}`} onClick={() => setPrompt(preset)}
                                className="rounded-full border border-border/70 bg-card px-4 py-2 text-sm text-muted-foreground shadow-sm transition-colors hover:border-foreground/20 hover:text-foreground">
                                {preset}
                            </button>
                        ))}
                    </div>
                    <div className="mt-8 w-full max-w-[1000px]"><CreateComposer key={activeSessionId} {...composerProps} inline /></div>
                </div> : <>
                    <div ref={feed} onScroll={({ currentTarget: el }) => { followFeed.current = Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight; }} className={`thin-scrollbar min-h-0 flex-1 overflow-y-auto px-6 pt-8 lg:px-10 lg:pt-10 ${proposal || questions ? "pb-4" : "pb-96 sm:pb-80"}`}>
                        <div className="mx-auto w-full max-w-[1000px]">
                            <div className="mb-10 flex items-center justify-between gap-4">
                                {modelOrigin && <Button variant="ghost" size="sm" onClick={() => navigate(`/canvas/${encodeURIComponent(modelOrigin.canvasId)}?modelNode=${encodeURIComponent(modelOrigin.nodeId)}`)}><ArrowLeft />返回画布</Button>}
                                {drawingOrigin && <Button variant="ghost" size="sm" onClick={() => navigate(`/canvas/${encodeURIComponent(drawingOrigin.canvasId)}`)}><ArrowLeft />返回画布</Button>}
                                <h2 className="min-w-0 truncate text-[26px] font-semibold tracking-[-0.03em]">{session?.title || "新对话"}</h2>
                                <div className="flex shrink-0 items-center gap-2">
                                    <Button variant="outline" size="sm" onClick={() => createSession()}><Plus data-icon="inline-start" />新建对话</Button>
                                    <Button variant="outline" size="sm" onClick={() => setHistoryOpen(true)}><History data-icon="inline-start" />创作记录</Button>
                                </div>
                            </div>
                            <BranchSource origin={agentThread?.origin} open={agent.threads.some(t => t.id === agentThread?.origin?.sourceSessionId) ? () => openSession(agentThread!.origin!.sourceSessionId) : undefined}/>
                            {agentThread ? (
                                <CreateAgentConversation insert={agentMode ? text => setPrompt(value => value ? `${value}\n${text}` : text) : undefined} history={agentMode && !agentRunning ? history.actions : undefined} onRestore={prompt || references.length || missingSession ? undefined : item => {
                                    setPrompt(item.mentionDraft ?? item.text);
                                    setReferences([...item.references ?? [], ...(item.documents ?? []).map(documentDraft)]);
                                }} thread={agentThread} logs={entries} actions={actions} running={agentRunning} agentMode={agentMode} compacting={agent.compacting} snapshot={snapshot} config={generationConfig} onChangeCard={changeGenerationCard} onConfirmGeneration={confirmAgentGeneration} onRejectGeneration={rejectAgentGeneration} />
                            ) : (
                                <div className="flex flex-col gap-10">
                                    {entries.map((log) => <CreateEntry key={log.id} log={log} actions={actions} />)}
                                </div>
                            )}
                        </div>
                    </div>
                    {questions || proposal ? <div className="mx-auto grid max-h-[85%] w-full max-w-[1048px] grid-rows-[repeat(2,minmax(0,auto))] overflow-y-auto px-3 pb-3 sm:px-6 sm:pb-5">
                        <div className="thin-scrollbar min-h-0 overflow-y-auto overscroll-contain">
                            <AgentApprovals session={createKey(activeSessionId)} />
                        </div>
                        {questions ? <CodexQuestions pending={questions} /> : proposal && <CodexConfirmation key={activeSessionId} pending={proposal} />}
                    </div> : composer}
                </>}
            </section>
            <GenerationWorkspaceSheet title="创作记录" open={historyOpen} onOpenChange={setHistoryOpen} height="min(736px, 100dvh)">
                <CreateHistory sessions={sessions} activeId={activeSessionId} onSelect={(id) => { openSession(id); setHistoryOpen(false); }} onCreate={() => { createSession(); setHistoryOpen(false); }} onDelete={deleteSession} className="border-r-0 p-0" />
            </GenerationWorkspaceSheet>
            <PromptSelectDialog open={promptDialogOpen} onOpenChange={setPromptDialogOpen} onSelect={setPrompt} />
            <AssetPickerModal creativeProjectId={creativeProjectId} open={assetPickerOpen} parentSignal={pageSignal.current.signal} onInsert={insertPickedAsset} onClose={() => setAssetPickerOpen(false)} />
            {preview ? <ImagePreviewGroup items={preview.items} current={preview.index} open onChange={preview.select} onOpenChange={(open) => { if (!open) preview.close(); }} /> : null}
        </main>
    );
}

