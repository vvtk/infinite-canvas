import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getAgentUsage, type CanvasNodeContext, type RunTextAgentInput, type RunTextAgentResult, type TextAgentTool, type TextAgentToolResult } from "@infinite-canvas/plugin-sdk";
import { z } from "zod";
import { isModelFile } from "../viewer/model-format";
import type { Axis, DisplayState } from "../session";
import type { ViewerBridge } from "./viewer-bridge";
import { decodeDxfText, readDxf, summarizeDxf } from "./dxf";
import { useSketchupHistory, type AgentAttachment, type SketchupTurn } from "./history";
import { createSketchupTurnParts } from "./turn-parts";
import type { SketchupTurnPart } from "./turn-parts";
import { traceSketchupTools } from "./tool-trace";

const imageTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const extensionMime: Record<string, string> = { ".dxf": "application/dxf", ".skp": "application/octet-stream", ".glb": "model/gltf-binary" };
const system = [
    "你是 SketchUp 查看器专属 Agent，只处理当前查看器、当前会话附件和上游连接内容。",
    "你可以读取和分析 DXF，导入并查看 SKP 或 GLB，调整当前模型视图和截图。",
    "不要生成绘图配方，不要修改 DXF，不要修改模型几何，不要伪造未读取到的文件内容。",
    "当前消息中的附件已经预先提供，读取或导入文件时直接使用消息中给出的 attachmentId。",
    "回答模型结构或 DXF 细节前先调用读取工具。",
].join("\n");

function errorText(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}
function fileType(name: string, mimeType?: string) {
    const extension = name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? "";
    return extensionMime[extension] ?? mimeType ?? "application/octet-stream";
}
function isDxf(name: string) { return name.toLowerCase().endsWith(".dxf"); }
function attachmentId(source: AgentAttachment["source"], id: string) { return `${source}:${id}`; }
function isModelBusy(error: unknown) {
    const message = errorText(error).toLowerCase();
    return message.includes("model_busy") || message.includes("503") || message.includes("overloaded") || message.includes("service unavailable");
}

function upstreamAttachments(ctx: CanvasNodeContext): AgentAttachment[] {
    return ctx.getUpstream().flatMap(node => {
        const metadata = node.metadata;
        if (!metadata) return [];
        const modelView = node.type === "sketchup-viewer:model" ? metadata.sketchupView as { slot?: string; name?: string } | undefined : undefined;
        const slot = node.type === "cadcraft:drawing" ? metadata.cadSlot : modelView?.slot;
        const file = metadata.attachments?.find(item => item.slot === slot);
        if (!file || typeof slot !== "string") return [];
        const name = node.type === "cadcraft:drawing" ? String(metadata.cadName ?? node.title) : String(modelView?.name ?? node.title);
        return [{ id: attachmentId("upstream", node.id), name, mimeType: fileType(name), storageKey: file.storageKey, source: "upstream" as const, nodeId: node.id }];
    });
}

function currentAttachment(ctx: CanvasNodeContext): AgentAttachment[] {
    const metadata = ctx.node.metadata;
    const view = metadata?.sketchupView as { slot?: string; name?: string } | undefined;
    const file = metadata?.attachments?.find(item => item.slot === view?.slot);
    if (!file || !view?.slot) return [];
    return [{ id: attachmentId("current", ctx.node.id), name: view.name ?? ctx.node.title, mimeType: fileType(view.name ?? ctx.node.title), storageKey: file.storageKey, source: "current", nodeId: ctx.node.id }];
}

export function useSketchupAgent(ctx: CanvasNodeContext, options: { bridge: React.MutableRefObject<ViewerBridge | null>; ready: boolean }) {
    const { projectId, signal } = ctx.scope;
    useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const history = useSketchupHistory(ctx);
    const [prompt, setPrompt] = useState("");
    const [model, setModel] = useState("");
    const [status, setStatus] = useState("");
    const [settingsError, setSettingsError] = useState("");
    const [settingsSaving, setSettingsSaving] = useState(false);
    const [compactNotice, setCompactNotice] = useState("");
    const [liveTurn, setLiveTurn] = useState<{ id: string; parts: SketchupTurnPart[] } | null>(null);
    const [uploads, setUploads] = useState<AgentAttachment[]>([]);
    const [removedDefaultIds, setRemovedDefaultIds] = useState<string[]>([]);
    const [uploading, setUploading] = useState(false);
    const [referenceError, setReferenceError] = useState("");
    const running = useRef<AbortController | null>(null);
    const turns = history.active?.turns ?? [];
    const models = ctx.models.listModels({ capability: "text" });
    const selectedModel = model || ctx.models.defaultModel({ capability: "text" });
    const settings = ctx.models.getTextAgentSettings?.({ model: selectedModel });
    const storedContext = history.active?.context;
    const defaultReferences = useMemo(() => [...currentAttachment(ctx), ...upstreamAttachments(ctx)], [ctx]);
    const defaultReferenceKey = defaultReferences.map(reference => `${reference.id}:${reference.storageKey}`).join("|");
    const defaultReferenceKeyRef = useRef(defaultReferenceKey);
    useEffect(() => {
        if (defaultReferenceKeyRef.current === defaultReferenceKey) return;
        defaultReferenceKeyRef.current = defaultReferenceKey;
        setRemovedDefaultIds([]);
    }, [defaultReferenceKey]);
    const references = useMemo(() => [
        ...defaultReferences.filter(reference => !removedDefaultIds.includes(reference.id)),
        ...uploads,
    ], [defaultReferences, removedDefaultIds, uploads]);
    const usage = useMemo(() => getAgentUsage(turns.flatMap(turn => turn.metrics?.usage ? [turn.metrics.usage] : [])), [turns]);
    const latestMetrics = turns.findLast(turn => turn.metrics)?.metrics;
    const contextWindow = storedContext?.model === selectedModel ? settings?.contextWindow : storedContext && ctx.models.getTextAgentSettings?.({ model: storedContext.model })?.contextWindow;
    const boundary = storedContext?.throughTurnId ? turns.findIndex(turn => turn.id === storedContext.throughTurnId) : -1;
    const contextTurns = turns.slice(boundary + 1).filter(turn => turn.result || turn.images?.length || turn.attachments?.length || turn.error);
    const contextMessages = (): NonNullable<RunTextAgentInput["history"]> => contextTurns.flatMap(turn => [
        {
            role: "user" as const,
            content: `${turn.prompt}${turn.attachments?.length ? `\n附件：${turn.attachments.map(attachment => `${attachment.name}（${attachment.mimeType}）`).join("、")}` : ""}`,
            ...(turn.images?.length ? { references: turn.images.map(({ storageKey }) => ({ storageKey })) } : {}),
        },
        ...(turn.result ? [{ role: "assistant" as const, content: turn.result.summary }] : turn.error ? [{ role: "assistant" as const, content: turn.error }] : []),
    ]);

    function updatedContext(result: RunTextAgentResult, sentTurns: SketchupTurn[]) {
        const compressed = result.compaction;
        const lastCovered = compressed && sentTurns[sentTurns.length - compressed.keptTurns - 1];
        return { model: selectedModel, tokens: result.contextTokens, summary: compressed?.summary ?? storedContext?.summary, throughTurnId: lastCovered?.id ?? storedContext?.throughTurnId };
    }

    async function compact() {
        if (!ctx.models.runTextAgent || running.current || settingsSaving || uploading || !history.canSend || !history.canWrite() || contextTurns.length <= 2 || signal.aborted) return;
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        running.current = controller;
        setCompactNotice("");
        setStatus("正在压缩上下文");
        try {
            const result = await ctx.models.runTextAgent({ prompt: "", tools: {}, model: selectedModel, history: contextMessages(), context: { summary: storedContext?.summary }, compactContext: true, signal: active });
            active.throwIfAborted();
            if (!result.compaction) throw new Error("SketchUp Agent 对话上下文压缩失败，请重试。");
            if (await history.saveContext(updatedContext(result, contextTurns))) setCompactNotice("已总结较早内容，保留最近两轮原文。完整聊天记录仍可查看。");
        } catch (error) {
            if (!signal.aborted) setCompactNotice(active.aborted ? "已停止压缩上下文。" : errorText(error));
        } finally {
            running.current = null;
            if (!signal.aborted) setStatus("");
        }
    }

    async function readAttachment(attachment: AgentAttachment, active: AbortSignal) {
        if (attachment.source === "upload") {
            const file = await ctx.plugin.files.read(attachment.storageKey);
            if (!file) throw new Error(`附件 ${attachment.name} 已失效。`);
            return file;
        }
        return ctx.media.read(attachment.storageKey, undefined, active);
    }
    function resolveAttachment(id: string, availableReferences: AgentAttachment[]) {
        const attachment = availableReferences.find(item => item.id === id);
        if (!attachment) throw new Error(`当前消息中找不到附件 ${id}。`);
        return attachment;
    }
    function createTools(active: AbortSignal, availableReferences = references) {
        const tool = (description: string, inputSchema: z.ZodTypeAny, execute: (value: any, signal: AbortSignal) => Promise<TextAgentToolResult>): TextAgentTool => ({ description, inputSchema, execute });
        return {
            sketchup_read_dxf: tool("读取指定 DXF 的摘要、实体统计、图层、行范围或关键词。", z.object({ attachmentId: z.string().min(1), start: z.number().int().positive().optional(), end: z.number().int().positive().optional(), match: z.string().min(1).optional() }).strict(), async (value, caller) => {
                const signal = AbortSignal.any([active, caller]);
                const attachment = resolveAttachment(value.attachmentId, availableReferences);
                if (!isDxf(attachment.name)) return { ok: false, error: `${attachment.name} 不是 DXF 文件。` };
                let decoded: ReturnType<typeof decodeDxfText>;
                try { decoded = decodeDxfText(await readAttachment(attachment, signal).then(file => file.arrayBuffer())); }
                catch (error) { return { ok: false, error: `读取 ${attachment.name} 失败：${errorText(error)}` }; }
                if ("error" in decoded) return { ok: false, error: `无法读取 ${attachment.name}：${decoded.error}` };
                try {
                    const lines = readDxf(decoded.text, value);
                    try {
                        const summary = summarizeDxf(decoded.text);
                        return { ok: true, result: { ...summary, encoding: decoded.encoding, parsed: true, ...(lines ? { lines } : {}) } } as TextAgentToolResult;
                    } catch (error) {
                        const parseError = errorText(error);
                        if (lines) return { ok: true, result: { encoding: decoded.encoding, parsed: false, parseError, lines } } as TextAgentToolResult;
                        return { ok: false, error: `${attachment.name} 解析失败：${parseError}` };
                    }
                } catch (error) {
                    return { ok: false, error: `${attachment.name} 读取失败：${errorText(error)}` };
                }
            }),
            sketchup_import_model: tool("从附件导入并在当前 SketchUp 查看器中打开模型。", z.object({ attachmentId: z.string().min(1) }).strict(), async (value, caller) => {
                const signal = AbortSignal.any([active, caller]);
                const attachment = resolveAttachment(value.attachmentId, availableReferences);
                if (!isModelFile(attachment.name)) return { ok: false, error: "请选择 .skp 或 .glb 模型附件。" };
                const file = await readAttachment(attachment, signal);
                const view = await options.bridge.current?.importModel(new File([file], attachment.name, { type: attachment.mimeType }), signal);
                return view ? { ok: true, result: view } : { ok: false, error: "查看器尚未准备好。" };
            }),
            sketchup_get_view: tool("读取当前模型、相机、显示和选择状态。", z.object({}).strict(), async (_value, caller) => {
                const view = await options.bridge.current?.getView(AbortSignal.any([active, caller]));
                return view ? { ok: true, result: view } : { ok: false, error: "查看器尚未准备好。" };
            }),
            sketchup_set_view: tool("调整当前模型的视图、显示项或剖切设置。", z.object({ preset: z.enum(["front", "back", "left", "right", "top", "fit"]).optional(), tool: z.enum(["select", "orbit", "pan"]).optional(), selection: z.string().min(1).optional(), wireframe: z.boolean().optional(), materials: z.boolean().optional(), background: z.boolean().optional(), shadows: z.boolean().optional(), section: z.object({ axis: z.enum(["x", "y", "z"]), offset: z.number().min(0).max(1).optional(), reversed: z.boolean().optional() }).nullable().optional() }).strict(), async (value, caller) => {
                const view = await options.bridge.current?.setView({ preset: value.preset, tool: value.tool, selection: value.selection, display: { wireframe: value.wireframe, materials: value.materials, background: value.background, shadows: value.shadows } as Partial<DisplayState>, section: value.section as { axis: Axis; offset?: number; reversed?: boolean } | null | undefined }, AbortSignal.any([active, caller]));
                return view ? { ok: true, result: view } : { ok: false, error: "查看器尚未准备好。" };
            }),
            sketchup_capture_view: tool("截取当前视角并添加到画布。", z.object({}).strict(), async (_value, caller) => {
                await options.bridge.current?.capture(AbortSignal.any([active, caller]));
                return { ok: true, result: { captured: true } };
            }),
        };
    }

    async function addFiles(files: File[]) {
        if (!files.length || uploading || running.current) return;
        setUploading(true);
        setReferenceError("");
        try {
            for (const file of files) {
                const extension = file.name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? "";
                if (!file.type.startsWith("image/") && ![".dxf", ".skp", ".glb"].includes(extension)) throw new Error("请选择图片、DXF、SKP 或 GLB 附件");
                const key = `sketchup-agent/${crypto.randomUUID()}/${file.name}`;
                await ctx.plugin.files.write(key, file);
                let modelStorageKey: string | undefined;
                if (imageTypes.has(file.type)) {
                    const image = await ctx.images.store(file, signal, { thumbnail: true });
                    if (!image.storageKey) {
                        URL.revokeObjectURL(image.url);
                        throw new Error(`图片附件 ${file.name} 未保存，请重试。`);
                    }
                    URL.revokeObjectURL(image.url);
                    modelStorageKey = image.storageKey;
                }
                setUploads(list => [...list, { id: attachmentId("upload", key), name: file.name, mimeType: fileType(file.name, file.type), storageKey: key, source: "upload", modelStorageKey }]);
            }
        } catch (error) {
            if (!signal.aborted) setReferenceError(errorText(error));
        } finally {
            if (!signal.aborted) setUploading(false);
        }
    }

    async function start(text: string, caller: AbortSignal, draftReferences = references) {
        if (!options.ready) throw new Error("SketchUp 查看器尚未就绪");
        if (!ctx.models.runTextAgent || running.current || settingsSaving || uploading || !history.canWrite() || !history.canSend) throw new Error("SketchUp Agent 当前不可用");
        const controller = new AbortController();
        const active = AbortSignal.any([signal, caller, controller.signal]);
        const entry: SketchupTurn = { id: crypto.randomUUID(), prompt: text };
        const parts = createSketchupTurnParts();
        const showParts = () => { if (!signal.aborted) setLiveTurn({ id: entry.id, parts: parts.snapshot(active.aborted ? "stopped" : undefined) }); };
        active.addEventListener("abort", showParts, { once: true });
        running.current = controller;
        let accepted = false;
        let modelText = "";
        let metrics: SketchupTurn["metrics"];
        let nextContext;
        setCompactNotice("");
        setStatus("正在分析模型");
        try {
            const turnReferences = draftReferences;
            entry.attachments = turnReferences.map(({ id, name, storageKey, mimeType, modelStorageKey, source, nodeId }) => ({ id, name, storageKey, mimeType, ...(modelStorageKey ? { modelStorageKey } : {}), source, ...(nodeId ? { nodeId } : {}) }));
            entry.images = turnReferences.filter(item => item.mimeType.startsWith("image/")).map(({ name, storageKey, modelStorageKey }) => ({ name, storageKey: modelStorageKey ?? storageKey }));
            if (!await history.record(entry, "submit")) throw new Error("SketchUp Agent 消息尚未保存");
            accepted = true;
            setPrompt("");
            setUploads([]);
            setRemovedDefaultIds(defaultReferences.map(reference => reference.id));
            setReferenceError("");
            const attachmentText = turnReferences.length ? `\n当前附件：${turnReferences.map(item => `${item.id}=${item.name}（${item.mimeType}，${item.source}）`).join("、")}` : "";
            const input: RunTextAgentInput = { prompt: `${text}${attachmentText}`, model: selectedModel, system, history: contextMessages(), context: { summary: storedContext?.summary, tokens: storedContext?.tokens }, references: turnReferences.filter(item => item.mimeType.startsWith("image/")).map(item => ({ storageKey: item.modelStorageKey ?? item.storageKey })), tools: createTools(active, turnReferences), onDelta: reply => { if (!active.aborted) { parts.onText(reply); showParts(); } } };
            const webSearch = settings?.webSearch;
            const result = await ctx.models.runTextAgent(traceSketchupTools(input, active, call => { parts.onTool(call); showParts(); }, webSearch));
            modelText = result.text;
            metrics = { usage: result.usage, outputTokensPerSecond: result.outputTokensPerSecond };
            nextContext = updatedContext(result, [...contextTurns, entry]);
            if (!signal.aborted) {
                parts.finish(result.text, modelText);
                await history.record({ ...entry, result: { summary: result.text }, metrics, parts: parts.snapshot("failed") }, "finish", nextContext);
            }
            return result;
        } catch (error) {
            if (accepted && !signal.aborted) {
                const stopped = active.aborted;
                const detail = errorText(error);
                const busy = !stopped && isModelBusy(error);
                await history.record({ ...entry, metrics, parts: parts.snapshot(stopped ? "stopped" : "failed"), error: stopped ? "任务已停止。" : busy ? `服务繁忙，请稍后重试（原始错误：${detail}）` : detail, ...(busy ? { retryable: true } : {}) }, "finish");
            }
            throw error;
        } finally {
            active.removeEventListener("abort", showParts);
            running.current = null;
            if (!signal.aborted) { setLiveTurn(null); setStatus(""); }
        }
    }

    return {
        models, model, selectedModel, setModel: (value: string) => { setSettingsError(""); setModel(value); }, settings, settingsError, settingsSaving,
        compactNotice, compact, canCompact: contextTurns.length > 2 && history.canSend && !uploading, refreshSettings: () => undefined,
        async updateSettings(patch: Parameters<typeof ctx.models.setTextAgentSettings>[0]["patch"]) {
            if (!ctx.models.setTextAgentSettings || !selectedModel || running.current || settingsSaving) return;
            setSettingsSaving(true);
            setSettingsError("");
            try { await ctx.models.setTextAgentSettings({ model: selectedModel, patch }); }
            catch (error) { if (!signal.aborted) setSettingsError(`模型设置未保存：${errorText(error)}`); }
            finally { if (!signal.aborted) setSettingsSaving(false); }
        },
        prompt, setPrompt, turns, history, status, liveTurn, references, usage, outputTokensPerSecond: latestMetrics?.outputTokensPerSecond, contextTokens: storedContext?.tokens, contextWindow,
        uploading, referenceError, signal, images: ctx.images,
        async selectChat(id: string | null) {
            if (running.current || !await history.select(id)) return false;
            setPrompt("");
            setUploads([]);
            setRemovedDefaultIds([]);
            setCompactNotice("");
            return true;
        },
        isRunning: () => Boolean(running.current),
        stop: () => running.current?.abort(new Error("用户停止了 SketchUp Agent 任务")),
        submit: () => { const text = prompt.trim(); if (text && !running.current) void start(text, signal).catch(() => {}); },
        retry: (turn: SketchupTurn) => {
            if (running.current || turn.retryable !== true) return;
            const attachments = (turn.attachments ?? []).map(item => ({
                id: item.id ?? attachmentId(item.source ?? "upload", item.storageKey),
                ...item,
                source: item.source ?? "upload",
            }));
            void start(turn.prompt, signal, attachments).catch(() => {});
        },
        addFiles,
        removeReference(ref: AgentAttachment) {
            if (running.current) return;
            if (ref.source === "upload") {
                setUploads(list => list.filter(item => item.id !== ref.id));
                return;
            }
            setRemovedDefaultIds(list => list.includes(ref.id) ? list : [...list, ref.id]);
        },
    };
}



export type SketchupAgent = ReturnType<typeof useSketchupAgent>;
