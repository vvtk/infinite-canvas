import { toolDescriptions } from "./tool-descriptions";
import { useNodeAgentSession } from "@infinite-canvas/plugin-sdk/ui/node-agent-panel";
import { useNodeConversation, useNodeAgentThreads } from "@infinite-canvas/plugin-sdk/ui/node-agent-threads";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { withConversation, type NodeDispatch, createNodeAgentProgress, agentCanvasAttachmentAccept, documentAccept, documentMime, uploadAgentDocument, attachmentDocuments, attachmentDraftKey, removeAgentReference, attachmentImageReferences, attachmentMimeType, agentTextReferences, buildAgentPromptSources, decodeDxfText, formatAgentTextReferences, formatAttachmentContext, getAgentReferenceNodes, agentDisplaySnapshot, getAgentUsage, markAgentAttachments, resolveAgentPrompt, retainAgentAttachmentVisibility,
    historicalFileAttachments, isFileAttachment, resolveAttachment, savedAttachments, upstreamAttachments,
    type AgentAttachment, type AgentAttachmentVisibility, type AgentTextReference, type CanvasInlinePanel, type CodexSelection, type NodeAgentRun, type CanvasNodeContext, type RunTextAgentInput, type RunTextAgentResult, type TextAgentToolResult } from "@infinite-canvas/plugin-sdk";
import { z } from "zod";
import type { ViewerBridge } from "./viewer-bridge";
import { missingCadOriginal } from "../commands/delegate";
import { savedModel } from "../nodes/model-resource";
import { readDxf, summarizeDxf } from "./dxf";
import type { SketchupTurn, SketchupThreadContext } from "./history";
import { toolLabels, traceSketchupTools } from "./tool-trace";
import { createSketchupTask, stepIdSchema, type SketchupTask } from "./task";
import { generateAgentGlb, readModel } from "../viewer/parse-model";
import { createTaskTools, importArtifact, sketchupTool as tool } from "./task-tools";

const imageTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const system = [
    "你是 SketchUp 查看器专属 Agent，负责分析参考资料、细化家具与其他三维模型、生成独立 GLB，以及在当前查看器中导入、检查和截图。保留原始附件与已保存的节点模型。",
    "普通查看、读取和直接导入附件无需计划。回答模型结构或 DXF 细节前先读取来源，使用当前消息或同一对话历史中提供的 attachmentId。视频和音频附件仅提供名称和类型信息。",
    "",
    "检查、验收或截图时用 sketchup_set_view 临时剖切，保存节点前或本轮结束时会自动恢复原剖切。仅在用户要求保留剖切视图时随 section 传 keepSection=true；用户要求关闭剖切或恢复完整模型时传 section=null。",
    "任务规划",
    "接到建模、转换或修改模型需求，先用 sketchup_plan 按当次目标、输入和复杂度制定步骤。每步写清具体交付或验收条件，例如目标包围盒、部件数量、排布节距或待核对的视角。简单模型可一次生成，复杂模型可分组生成。选择匹配的工具并传入 stepId，凭成功回执推进。用 analysis 步骤记录具体的拆件、尺寸或核对结论。根据实际结果修订未完成步骤，逐字保留已完成步骤。",
    "用户要求把已有模型的玻璃改透明时，直接执行任务计划，按 inspect_materials、edit_materials、import_model 步骤调用工具。未指定附件时读取当前查看器的模型。根据材质名称和引用部件确定 ID，再设置 opacity。确认共享材质的影响范围；如果目标与窗框等不应修改的部件共用材质，或无法辨认目标，暂停说明原因并请用户补充。修改成功后用产物 ID 自动导入查看器。用现有工具执行任务，禁止用 Python 脚本或手动导入说明代替执行。",
    "检查当前打开的模型时，直接调用 sketchup_inspect_model，省略 source 就读取左侧场景，无需用户再次上传。需要定位、测量门窗、墙柱等构件时，用 target.name 按工具返回的完整名称检查，或用 target=selection 检查用户选中的构件。使用返回的米制世界坐标和尺寸，Y 轴为高度。定位多层门头、洞口等由多个构件限定的区域时，先找出墙垛、门上框和楼板等相关名称，再用 target.names 批量取得各自的边界。同名构件可按 Y 标高归层。门头缺口可用两侧墙垛的内侧 X、上框顶 Y、上方板底 Y 和墙体 Z 厚度计算，先核对构件确实相邻。仅有包围盒时，以边界推导标注结果，洞口形状不明确时结合原始图纸。",
    "需要核实实际几何时，用 sketchup_probe_geometry 按世界坐标提交有限线段。定位门头缺口时，在预期墙厚两侧设置端点，覆盖多个横向位置和标高。验收时自动导入合并产物，复测原线段并核对命中名称是否为新增填充墙，再复测门扇、门框所在区域，检查是否出现新增墙体遮挡。可把探测登记为 probe_geometry 步骤，用 analysis 步骤记录逐项比对结果。探测结论只覆盖实际采样线段。",
    "按资料确定建模依据。文字提取用途、款式、外廓、数量和关键尺寸。图片识别可见轮廓、比例、接缝和配色，优先用已知尺寸定标，注明遮挡部件和透视推断。DXF 查单位、图层、轮廓和排布，平面图缺少高度时将高度视为待补充或推断。SKP／GLB 先用 sketchup_inspect_model 查实际包围盒、部件和几何统计。用户明确要求原样转换 DXF 时使用 sketchup_convert_dxf_to_glb，按源几何交付。",
    "用户要求将家具或其他现成模型合并到原建筑（包括继续之前分别生成的任务）时，核对模型来源，计划 inspect_model、按需 generate_glb、merge_models 和 import_model。sketchup_merge_models 可直接读取原建筑 SKP／GLB；已有家具用对话产物 ID、模型附件或当前查看器模型。用户指定来源优先；家具已在查看器时检查 previous、saved_node 和历史附件找原建筑。来源不能唯一确认时列出候选名称并暂停；文件失效时指出要重新导入的具体文件。基于包围盒、用户坐标和位置要求确定家具摆放；保留已有配准坐标，摆放信息不足时暂停询问。合并完成后直接导入合并产物，只有查看器回执确认才算交付。",
    "优先采用用户明确给出的尺寸，其次采用可核实的文件数据。效果预览可以推断普通细节，在 assumptions 逐项写明采用值、依据和近似范围。尺寸矛盾或缺失会影响装配、空间适配或明确验收指标时，调用 sketchup_pause 指出需要补充的具体尺寸或关系。",
    "",
    "家具与模型细化",
    "先根据目标和参考资料确定外廓、朝向、落地基准、主要构造，以及支撑件和可见连接。把可辨识的结构、功能件和外观件拆成独立命名的部件，优先做影响轮廓和使用关系的细节。只有参考或需求支持时才添加装饰、孔缝、五金和附件。",
    "桌椅按需拆分台面或坐面、靠背、扶手、腿、底脚与横撑，核对坐高、扶手高度和腿部净空。沙发和床按需区分底架、靠背或床头、坐垫或床垫、扶手及软包分段。柜体按需区分侧板、顶底板、背板、隔板、门、抽屉、把手和踢脚，核对板厚、门缝及内部空间。对于成排座椅等组合，核对单件尺寸、朝向、总数量、中心距和整排外廓。按具体款式选用上述细节。",
    "调用 sketchup_generate_glb 前，为各部件明确稳定的 ID、名称、形状、尺寸、位置、必要的旋转、颜色和数量。用长方体构建板件、圆柱构建圆腿或杆件、球体表现球形端件，用轮廓拉伸表达异形靠背等形状。用独立部件表现装配关系。线性重复件可用 repeat，count 包含原件，offset 是世界坐标中的相邻位移。同一 ID 替换已有部件，新 ID 追加部件。",
    "建模参数用毫米，X 为宽度，Y 为高度，Z 为深度。落地模型按 Y=0 定基准。盒体、圆柱和球体以中心定位，圆柱沿 Y 轴。盒体尺寸按 [宽,高,深] 填写。轮廓位于局部 XY 平面，使用有面积且不自交的点序，沿局部 +Z 拉伸。rotation 使用 XYZ 欧拉角和度数。以工具支持的几何、颜色和不透明度表现参考外观。窗、橱窗和玻璃栏板应把玻璃、窗框和栏杆分别建模，给玻璃薄板设置与参考匹配的浅色及小于 1 的 opacity，并为透视部位预留开口。磨砂和有色玻璃可按参考调整颜色和不透明度。说明曲面、软包、纹理和玻璃外观的近似程度。",
    "按用户要求或参考判断部件材质。需要木纹、布料、皮革、石材、混凝土或涂漆金属时，先调用 sketchup_search_materials 按材质关键词查找内置贴图；任务可将查找登记为 search_materials 步骤。为对应部件的 texture 填入实际返回的 ID，按方向和真实铺贴尺度设置 rotationDeg 与 tileMm。贴图部件一般省略 color 以保留素材原色。没有完全匹配时先查可用近似项，把替代或纯色处理写进 assumptions。生成回执的 textures 列出实际应用的部件和材质。",
    "生成前核对部件厚度、中心坐标、对称、对齐、落地高度和必要间隙，检查明显穿插或悬空。外墙与方柱、墙面与饰面等部件不得有同向外表面共面重叠。墙柱可用分段填充墙保持齐平并让接缝只相接，或按设计让柱面突出或退进。收到共面重叠的工具错误时，按报告的部件名修订尺寸和位置，重新生成并导入。生成后用工具回执核对部件名称、数量和包围盒，GLB 回执的尺寸单位为米。对照计划的验收条件修正明显偏差。将根据参数计算的关系与工具实际回读的结果分开说明。",
    "",
    "交付",
    "用生成的 artifactId 和导入步骤的 stepId 调用 sketchup_import_model。必要时用计划中的后续步骤验收最终产物。最后一步通过后系统会保存最终 GLB、视角和缩略图。收到 savedToNode 确认后才说明已保存。导入失败可重试导入，保存失败可重试保存。简要列出外廓尺寸、主要部件和影响结果的推断。",
].join("\n");

function errorText(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}
function isDxf(name: string) { return name.toLowerCase().endsWith(".dxf"); }
function attachmentId(source: AgentAttachment["source"], id: string) { return `${source}:${id}`; }
function isModelBusy(error: unknown) {
    const message = errorText(error).toLowerCase();
    return message.includes("model_busy") || message.includes("503") || message.includes("overloaded") || message.includes("service unavailable");
}

export function useSketchupAgent(ctx: CanvasNodeContext, options: { bridge: React.MutableRefObject<ViewerBridge | null>; ready: boolean; inline?: CanvasInlinePanel; uploadReferences?: CanvasInlinePanel["uploadReferences"] }) {
    const { projectId, signal } = ctx.scope;
    const snapshot = useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const history = useNodeAgentThreads<SketchupTurn, SketchupThreadContext>(ctx, options.inline, "sketchup-agent-history", "SketchUp Agent");
    const { running, liveTurn, status, setStatus, compactNotice, setCompactNotice } = history.forThread(history.selected);
    const [prompt, setPrompt] = useState("");
    const [model, setModel] = useState("");
    const [settingsError, setSettingsError] = useState("");
    const [settingsSaving, setSettingsSaving] = useState(false);
    const [uploads, setUploads] = useState<AgentAttachment[]>([]);
    const [hiddenDefaults, setHiddenDefaults] = useState<AgentAttachmentVisibility>(() => new Map());
    const [uploading, setUploading] = useState(false);
    const uploadInFlight = useRef(false);
    const [referenceError, setReferenceError] = useState("");
    const tasks = useRef(new Map<string, SketchupTask>());
    const [, renderTask] = useState(0);
    const currentTask = history.active && tasks.current.get(history.active.id);
    const turns = history.active?.turns ?? [];
    const agentSession = useNodeAgentSession(ctx, history, options.inline);
    const { session, selection, codexDraft } = agentSession;
    const models = session?.codex?.models.map(value => ({ value, label: value })) ?? ctx.models.listModels({ capability: "text" });
    const selectedModel = selection?.model ?? (session?.model || model || ctx.models.defaultModel({ capability: "text" }));
    const settings = session && !session.nativeLabel ? ctx.models.getTextAgentSettings?.({ model: selectedModel }) : undefined;
    const storedContext = history.active?.context;
    const upstream = useMemo(() => ctx.getUpstream(), [ctx, snapshot.nodes, snapshot.connections]);
    const referenceNodes = useMemo(() => getAgentReferenceNodes(upstream, snapshot.nodes, ctx.node.id, snapshot.connections), [upstream, snapshot.nodes, snapshot.connections, ctx.node.id]);
    const textReferences = referenceNodes.flatMap(agentTextReferences);
    const defaultReferences = useMemo(() => {
        const model = savedModel(ctx.getNode(ctx.node.id) ?? undefined);
        const connectedAttachments = upstreamAttachments(referenceNodes);
        if (!model) return connectedAttachments;
        const name = model.name ?? ctx.node.title;
        return [{
            id: attachmentId("current", ctx.node.id), source: "current" as const, nodeId: ctx.node.id,
            name, storageKey: model.storageKey, mimeType: attachmentMimeType(name),
        }, ...connectedAttachments];
    }, [ctx, snapshot.nodes, referenceNodes]);
    useEffect(() => setHiddenDefaults(current => retainAgentAttachmentVisibility(current, defaultReferences)), [defaultReferences]);
    const references = useMemo(() => [
        ...defaultReferences.filter(reference => !hiddenDefaults.has(attachmentDraftKey(reference))),
        ...uploads,
    ], [defaultReferences, hiddenDefaults, uploads]);
    const promptSources = useMemo(() => buildAgentPromptSources(upstream, snapshot.nodes, ctx.node.id, snapshot.connections, hiddenDefaults, references, attachmentDocuments(turns, [])),
        [upstream, snapshot.nodes, snapshot.connections, ctx.node.id, hiddenDefaults, references, turns]);
    const usage = useMemo(() => selection ? undefined : getAgentUsage(turns.flatMap(turn => turn.metrics?.usage ? [turn.metrics.usage] : [])), [!!selection, turns]);
    const latestMetrics = turns.findLast(turn => turn.metrics)?.metrics;
    const saved = options.inline?.agentRuns?.snapshot?.(history.selected);
    const agentSnapshot = session && agentDisplaySnapshot(saved, {
        native: !!selection, model: selection?.model ?? models.find(option => option.value === selectedModel)?.label ?? selectedModel,
        effort: selection?.effort, settings, running: history.busy(history.selected), status: history.status(history.selected),
        goal: saved?.goal ?? selection?.interaction, usage, current: latestMetrics?.usage, speed: latestMetrics?.outputTokensPerSecond,
        contextTokens: storedContext?.model === selectedModel ? storedContext.tokens : undefined,
    });
    const boundary = storedContext?.throughTurnId ? turns.findIndex(turn => turn.id === storedContext.throughTurnId) : -1;
    const contextTurns = turns.slice(boundary + 1).filter(turn => turn.result || turn.images?.length || turn.attachments?.length || turn.error);
    const contextMessages = (rows = contextTurns): NonNullable<RunTextAgentInput["history"]> => rows.flatMap(turn => [
        {
            role: "user" as const,
            content: `${turn.prompt}${formatAgentTextReferences(turn.textReferences)}${turn.attachments?.length ? `\n附件：${turn.attachments.map(attachment => `${attachment.name}（${attachment.mimeType}）`).join("、")}` : ""}`,
            references: attachmentImageReferences(savedAttachments(turn)),
        },
        ...(turn.result ? [{ role: "assistant" as const, content: turn.result.summary }] : turn.error ? [{ role: "assistant" as const, content: turn.error }] : []),
    ]);

    function updatedContext(result: RunTextAgentResult, sentTurns: SketchupTurn[], runModel: string, previous?: SketchupThreadContext) {
        const compressed = result.compaction;
        const lastCovered = compressed && sentTurns[sentTurns.length - compressed.keptTurns - 1];
        return { model: runModel, tokens: result.contextTokens, summary: compressed?.summary ?? previous?.summary, throughTurnId: lastCovered?.id ?? previous?.throughTurnId };
    }

    async function compact() {
        if (!ctx.models.runTextAgent || running.current || settingsSaving || uploading || !history.canSend || !history.canWrite() || contextTurns.length <= 2 || signal.aborted) return;
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        const run = history.forThread(history.selected).begin(controller, active, false, false);
        let saved = false;
        setCompactNotice("");
        setStatus("正在压缩上下文");
        try {
            const result = await ctx.models.runTextAgent({ prompt: "", projectConversation: { nodeId: ctx.node.id, threadId: history.selected, userText: "" }, tools: {}, model: selectedModel, history: contextMessages(), context: { summary: storedContext?.summary }, compactContext: true, signal: active });
            active.throwIfAborted();
            if (!result.compaction) throw new Error("SketchUp Agent 对话上下文压缩失败，请重试。");
            saved = await history.saveContext(updatedContext(result, contextTurns, selectedModel, storedContext));
            if (saved) setCompactNotice("已总结较早内容，保留最近两轮原文。完整聊天记录仍可查看。");
        } catch (error) {
            if (!signal.aborted) setCompactNotice(active.aborted ? "已停止压缩上下文。" : errorText(error));
        } finally {
            run.finish(saved ? "已完成" : "失败");
        }
    }

    async function readAttachment(attachment: AgentAttachment, active: AbortSignal) {
        if (attachment.source === "upload") {
            const file = attachment.storageKey && await ctx.plugin.files.read(attachment.storageKey);
            if (!file) throw new Error(`附件 ${attachment.name} 已失效。`);
            return file;
        }
        return ctx.media.read(attachment.storageKey, attachment.url, active);
    }
    const getSavedModel = () => savedModel(ctx.getNode(ctx.node.id) ?? undefined);
    function createTools(active: AbortSignal, availableReferences: AgentAttachment[], task: SketchupTask) {
        return {
            ...createTaskTools({
                active, attachments: availableReferences, task, bridge: () => options.bridge.current,
                getSavedModel, readAttachment, generate: generateAgentGlb, readModel,
            }),
            sketchup_read_dxf: tool(toolDescriptions.sketchup_read_dxf, z.object({ attachmentId: z.string().min(1), start: z.number().int().positive().optional(), end: z.number().int().positive().optional(), match: z.string().min(1).optional(), stepId: stepIdSchema.optional() }).strict(), async (value, caller) => {
                const signal = AbortSignal.any([active, caller]);
                return task.step(value.stepId, "read_dxf", signal, async () => {
                    const attachment = resolveAttachment(value.attachmentId, availableReferences);
                    if (!isDxf(attachment.name)) return { ok: false, error: `${attachment.name} 不是 DXF 文件。` };
                    let decoded: ReturnType<typeof decodeDxfText>;
                    try { decoded = decodeDxfText(await readAttachment(attachment, signal).then(file => { signal.throwIfAborted(); return file.arrayBuffer(); })); }
                    catch (error) { return { ok: false, error: `读取 ${attachment.name} 失败：${errorText(error)}` }; }
                    signal.throwIfAborted();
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
                }, "已读取 DXF");
            }),
            sketchup_get_view: tool(toolDescriptions.sketchup_get_view, z.object({ stepId: stepIdSchema.optional() }).strict(), async (value, caller) => {
                const signal = AbortSignal.any([active, caller]);
                return task.step(value.stepId, "get_view", signal, async () => {
                    const view = await options.bridge.current?.getView(signal);
                    return view ? { ok: true, result: view } : { ok: false, error: "查看器尚未准备好。" };
                });
            }),
            sketchup_set_view: tool(toolDescriptions.sketchup_set_view, z.object({
                preset: z.enum(["front", "back", "left", "right", "top", "fit"]).optional(),
                tool: z.enum(["select", "orbit", "pan"]).optional(),
                selection: z.string().min(1).optional(),
                wireframe: z.boolean().optional(),
                materials: z.boolean().optional(),
                background: z.boolean().optional(),
                shadows: z.boolean().optional(),
                section: z.object({
                    axis: z.enum(["x", "y", "z"]),
                    offset: z.number().min(0).max(1).optional(),
                    reversed: z.boolean().optional(),
                }).nullable().optional(),
                keepSection: z.boolean().optional().describe("仅当用户要求保留剖切视图时设为 true"),
                stepId: stepIdSchema.optional(),
            }).strict(), async (value, caller) => {
                const signal = AbortSignal.any([active, caller]);
                return task.step(value.stepId, "set_view", signal, async () => {
                    const { preset, tool, selection, wireframe, materials, background, shadows, section, keepSection } = value;
                    const view = await options.bridge.current?.setView({
                        preset, tool, selection, display: { wireframe, materials, background, shadows }, section, keepSection,
                    }, signal, active);
                    return view ? { ok: true, result: view } : { ok: false, error: "查看器尚未准备好。" };
                });
            }),
            sketchup_capture_view: tool(toolDescriptions.sketchup_capture_view, z.object({ stepId: stepIdSchema.optional() }).strict(), async (value, caller) => {
                const signal = AbortSignal.any([active, caller]);
                return task.step(value.stepId, "capture_view", signal, async () => {
                    const bridge = options.bridge.current;
                    if (!bridge) return { ok: false, error: "查看器尚未准备好。" };
                    await bridge.capture(signal);
                    return { ok: true, result: { captured: true } };
                });
            }),
        };
    }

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
                const extension = file.name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? "";
                if (!file.type.startsWith("image/") && ![".dxf", ".skp", ".glb"].includes(extension)) throw new Error("请选择 PDF、Office、CSV、图片、DXF、SKP 或 GLB 附件");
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
                const mentionId = crypto.randomUUID();
                setUploads(list => [...list, { id: attachmentId("upload", key), mentionId, name: file.name, mimeType: attachmentMimeType(file.name, file.type), storageKey: key, source: "upload", modelStorageKey }]);
            }
        } catch (error) {
            if (!signal.aborted) setReferenceError(errorText(error));
        } finally {
            uploadInFlight.current = false;
            if (!signal.aborted) setUploading(false);
        }
    }

    function snapshotDraft() {
        if (!session || agentSession.saving || agentSession.unavailable) return null;
        const task = currentTask?.snapshot();
        try {
            const draft = resolveAgentPrompt(prompt.trim() || (task && !task.done ? "继续任务" : references.length ? "请查看本轮附件。" : ""), promptSources, references, textReferences, id => ctx.getNode(id)?.title);
            return { ...draft, selectedModel, codexDraft };
        } catch (error) {
            setReferenceError(errorText(error));
            return null;
        }
    }

    async function start(text: string, caller: AbortSignal, draftReferences: AgentAttachment[], runModel: string, textReferences: AgentTextReference[], retry = false, delegated = false, threadId = history.selected, codexDraft?: CodexSelection, report?: Parameters<NodeAgentRun>[3], resumeGoal = false, dispatch?: NodeDispatch, mentionDraft?: string) {
        const slot = history.forThread(threadId);
        const { running, setStatus, setLiveTurn, setCompactNotice, record } = slot;
        const thread = history.lookup(threadId);
        const turns = thread?.turns ?? [];
        const storedContext = thread?.context;
        const boundary = storedContext?.throughTurnId ? turns.findIndex(turn => turn.id === storedContext.throughTurnId) : -1;
        const contextTurns = turns.slice(boundary + 1).filter(turn => turn.result || turn.images?.length || turn.attachments?.length || turn.error);
        const currentTask = tasks.current.get(threadId);
        if (!options.ready) throw new Error("SketchUp 查看器尚未就绪");
        if (!ctx.models.runTextAgent || running.current || settingsSaving || uploading || !history.canWrite() || !history.canSend) throw new Error("SketchUp Agent 当前不可用");
        const controller = new AbortController();
        const active = AbortSignal.any([signal, caller, controller.signal]);
        active.throwIfAborted();
        if (currentTask?.snapshot()?.retrySave) throw new Error("请先重试保存已验收的 GLB。");
        const entry: SketchupTurn = { id: dispatch?.id ?? crypto.randomUUID(), prompt: text, mentionDraft };
        if (textReferences.length) entry.textReferences = textReferences;
        const run = slot.begin(controller, active, delegated, true, dispatch?.id);
        let outcome: "已完成" | "失败" | "待确认" = "失败";
        entry.round = { startedAt: slot.startedAt, roundId: resumeGoal ? turns.at(-1)?.round?.roundId : entry.id };
        const progress = createNodeAgentProgress(toolLabels, active, slot.startedAt, parts => setLiveTurn({ id: entry.id, parts }), report);
        let accepted = false;
        let task: SketchupTask | undefined;
        const alreadyCompleted = currentTask?.snapshot();
        let metrics: SketchupTurn["metrics"];
        let nextContext;
        setCompactNotice("");
        setStatus("生成中");
        try {
            const turnReferences = retry ? draftReferences : draftReferences.map((attachment, index) => ({ ...attachment, id: documentMime(attachment.name) ? attachment.id : `${entry.id}:${index + 1}` }));
            entry.attachments = turnReferences;
            if (!delegated && run.prepare && !await run.prepare(text, runModel, session?.codex?.groupId, toolDescriptions)) throw new Error("本轮引用未确认");
            if (!await record(entry, "submit", undefined, delegated)) throw new Error("SketchUp Agent 消息尚未保存");
            accepted = true;
            await dispatch?.saved();
            if (!dispatch && !retry && !delegated && !resumeGoal) run.consumeDraft(selection?.interaction, () => {
                setPrompt(value => value === prompt ? "" : value);
                const sentUploads = new Set(draftReferences.filter(item => item.source === "upload").map(item => item.id));
                setUploads(list => list.filter(item => !sentUploads.has(item.id)));
                setHiddenDefaults(current => markAgentAttachments(current, draftReferences.filter(item => item.source === "current"), "sent"));
                setReferenceError("");
            });
            await run.wait();
            task = tasks.current.get(threadId);
            if (!task) {
                task = createSketchupTask(() => { if (!signal.aborted) renderTask(value => value + 1); }, (file, active) => {
                    const bridge = options.bridge.current;
                    if (!bridge) throw new Error("查看器尚未准备好。");
                    return bridge.saveArtifact(file, active);
                });
                tasks.current.set(threadId, task);
            }
            task.begin();
            // 压缩只裁剪消息文本，已发送的附件仍属于当前对话。
            const historyFiles = historicalFileAttachments(turns, turnReferences);
            const attachmentText = formatAttachmentContext("当前附件", turnReferences) + formatAttachmentContext("本对话历史文件", historyFiles);
            const view = await options.bridge.current?.getView(active);
            const modelNames = { current: view?.model?.name, previous: view?.previousModelName, saved_node: getSavedModel()?.name };
            const modelSourceText = Object.values(modelNames).some(Boolean) ? `\n可读取的查看器模型来源：${JSON.stringify(modelNames)}` : "";
            const input: RunTextAgentInput = {
                prompt: `${text}${formatAgentTextReferences(textReferences)}${attachmentText}${modelSourceText}${task.describe()}`,
                model: runModel,
                system: delegated ? `${system}\n这是画布主 Agent 委派的执行任务。户型三维还原先读取上游 DXF 原件，核实单位、图层、墙体轮廓和门窗位置。依据已知高度建模并预留洞口，检查尺寸和空间关系。缺少必要高度时暂停并集中列出缺项，未经允许不得估算。不要把平面线稿转换当成三维还原。按计划导入、验收并保存 GLB 和视角预览。` : system,
                history: contextMessages(contextTurns),
                context: { summary: storedContext?.summary, tokens: storedContext?.tokens },
                documents: attachmentDocuments(turns, turnReferences),
                references: attachmentImageReferences(turnReferences),
                tools: createTools(active, [...turnReferences, ...historyFiles].filter(isFileAttachment), task),
                onProgress: progress.onProgress,
            };
            const webSearch = ctx.models.getTextAgentSettings?.({ model: runModel })?.webSearch;
            const projectConversation = { resumeGoal, messageId: entry.id, nodeId: ctx.node.id, threadId, delegated, userText: delegated ? "" : text, codexDraft };
            const reply = await ctx.models.runTextAgent(traceSketchupTools({ ...input, projectConversation }, active, progress.onTool, webSearch));
            active.throwIfAborted();
            const state = task.snapshot();
            const delivered = state?.done && state !== alreadyCompleted;
            const modelText = reply.finalText ?? reply.text;
            const paused = state && !state.done;
            const finished = progress.finish(state?.retrySave ? "failed" : paused ? "paused" : "done", modelText);
            const last = finished.parts.findLast(part => part.kind === "tool");
            const receipt = last?.kind === "tool" && last.call.status === "done" ? `已${last.call.label}。` : "";
            const summary = modelText.trim() || (delivered ? "最终 GLB 和视角已保存到节点。" : state?.reason || receipt);
            if (delivered) Object.assign(entry, await history.delivery(threadId, entry.id, reply.artifacts));
            else entry.artifacts = reply.artifacts;
            const result = { ...reply, text: summary, artifacts: entry.artifacts };
            metrics = { usage: result.usage, outputTokensPerSecond: result.outputTokensPerSecond };
            nextContext = updatedContext(result, [...contextTurns, entry], runModel, storedContext);
            const saved = await record({ ...entry, ...finished, result: { summary }, metrics }, "finish", nextContext);
            if (saved) outcome = state?.retrySave ? "失败" : paused ? "待确认" : "已完成";
            return result;
        } catch (error) {
            if (accepted && !signal.aborted) {
                const stopped = active.aborted;
                const detail = errorText(error);
                const busy = !stopped && isModelBusy(error);
                if (task?.snapshot()?.done && task.snapshot() !== alreadyCompleted) {
                    const summary = "最终 GLB 和视角已保存到节点。";
                    Object.assign(entry, await history.delivery(threadId, entry.id));
                    await record({ ...entry, ...progress.finish("done"), metrics, result: { summary } }, "finish");
                    outcome = "已完成";
                    return { text: summary, artifacts: entry.artifacts };
                }
                await record({ ...entry, ...progress.finish(stopped ? "stopped" : "failed"), metrics, error: stopped ? "任务已停止。" : busy ? `服务繁忙，请稍后重试（原始错误：${detail}）` : detail, ...(busy ? { retryable: true } : {}) }, "finish");
            }
            throw error;
        } finally {
            options.bridge.current?.restoreSection(active);
            task?.end(active.aborted ? "任务已停止，可以从下一步继续。" : "任务尚未完成，可以继续执行。");
            progress.dispose();
            run.finish(outcome);
            controller.abort();
        }
    }

    async function retryImport() {
        const retry = currentTask?.snapshot()?.retry;
        if (!currentTask || !retry || !options.ready || running.current || !history.canWrite() || signal.aborted) return;
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        const run = history.forThread(history.selected).begin(controller, active);
        let imported = false;
        try {
            await run.wait();
            setStatus("正在重试导入 GLB");
            currentTask.begin();
            await importArtifact(currentTask, options.bridge.current, retry.artifactId, retry.stepId, active);
            imported = true;
            currentTask.end("GLB 已导入，可以继续执行后续步骤。");
        } catch (error) { currentTask.end(active.aborted ? "导入已停止。" : errorText(error)); }
        finally { run.finish(imported ? "已完成" : "失败"); }
    }

    async function retrySave(caller = signal, threadId = history.selected) {
        const task = tasks.current.get(threadId);
        const slot = history.forThread(threadId);
        if (!task?.snapshot()?.retrySave || !options.ready || slot.running.current || signal.aborted) return;
        const controller = new AbortController();
        const active = AbortSignal.any([signal, caller, controller.signal]);
        const run = slot.begin(controller, active, caller !== signal);
        try {
            await run.wait();
            slot.setStatus("正在保存到节点");
            await task.saveFinal(active);
            const turn = history.threads.find(t => t.id === threadId)?.turns.at(-1);
            if (task.snapshot()?.done && turn) {
                const delivery = await history.delivery(threadId, turn.id, turn.artifacts);
                await slot.record({ ...turn, error: undefined, ...delivery, result: { summary: "GLB 已重新保存到节点。" },
                    round: turn.round && { ...turn.round, outcome: "done", endedAt: Date.now() } }, "finish");
                return delivery.artifacts;
            }
        } catch { /* 保存状态由任务回执更新 */ }
        finally { run.finish(task.snapshot()?.done ? "已完成" : "失败"); }
    }

    const delegate: NodeAgentRun = async ({ prompt, resume }, caller, threadId = "delegate", report) => {
        const { running } = history.forThread(threadId);
        const currentTask = tasks.current.get(threadId);
        const before = currentTask?.snapshot();
        if (before && !before.done && !resume) return { status: "paused", summary: "当前节点有未完成的 SketchUp 任务，请确认后继续。" };
        if (resume && (!before || before.done)) return { status: "failed", summary: "原 SketchUp 任务已结束或失效，请核对节点成果。" };
        if (running.current || uploading || settingsSaving) return { status: "failed", summary: "SketchUp 正在执行其他操作。" };
        let summary = "GLB 已重新保存到节点。";
        let artifacts: SketchupTurn["artifacts"];
        if (before?.retrySave) artifacts = await retrySave(caller, threadId);
        else {
            if (missingCadOriginal(referenceNodes, defaultReferences)) return { status: "failed", summary: "上游 CAD 节点尚未保存 DXF 原件，请先完成 CAD 交付。" };
            const result = await start(prompt, caller, defaultReferences, selectedModel, textReferences, false, true, threadId, undefined, report);
            summary = result.text;
            artifacts = result.artifacts;
        }
        caller.throwIfAborted();
        const state = tasks.current.get(threadId)?.snapshot();
        if (state?.retrySave) return { status: "save_failed", summary: state.reason || "GLB 已验收，保存未完成。" };
        if (state && !state.done) return { status: "paused", summary: [state.reason, summary].filter(Boolean).join("\n") };
        if (!state || state === before) return { status: "answered", summary, artifacts };
        const file = savedModel(ctx.getNode(ctx.node.id) ?? undefined);
        return file ? { status: "saved", summary, artifacts, fileName: file.name } : { status: "failed", summary: "未找到已保存的 GLB 原件。" };
    };

    function sendDraft(draft: NonNullable<ReturnType<typeof snapshotDraft>> & { resumeGoal?: boolean }, caller: AbortSignal, threadId?: string) {
        return start(draft.text, caller, draft.attachments, draft.selectedModel, draft.textReferences, false, false, threadId, draft.codexDraft, undefined, draft.resumeGoal, undefined, draft.mentionDraft);
    }

    function removeReferenceNode(sourceNodeId: string) {
        if (running.current) return;
        setReferenceError("");
        void removeAgentReference(ctx, sourceNodeId).catch(error => { if (!signal.aborted) setReferenceError(errorText(error)); });
    }

    const conversation = useNodeConversation<SketchupTurn>(options.inline, history, {
        model: selectedModel, session, disabled: uploading || !session || agentSession.saving || (!prompt.trim() && !references.length) || !!session.missing,
        draft: { text: prompt, attachments: references, textReferences },
        snapshot: () => resolveAgentPrompt(prompt.trim() || "请查看本轮附件。", promptSources, references, textReferences, id => ctx.getNode(id)?.title),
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
            const attachments = draft.attachments.map(file => {
                if (file.source !== "current") return file;
                const current = getSavedModel();
                if (!current || file.nodeId !== ctx.node.id) throw Error("当前节点模型已失效，请编辑后继续。");
                return { ...file, storageKey: current.storageKey, name: current.name ?? ctx.node.title };
            });
            return start(draft.text, signal, attachments, model, draft.textReferences, false, false, history.selected, undefined, undefined, false, dispatch, draft.mentionDraft);
        },
    });
    return {
        conversation, queue: conversation.queue,
        toolDescriptions, toolLabels,
        artifactScope: { canvasId: ctx.scope.projectId ?? snapshot.projectId, nodeId: ctx.node.id, pluginId: "sketchup-viewer" as const, threadId: history.selected },
        nodeTask: tasks.current.get(history.activity?.id ?? history.threads[0]?.id)?.snapshot(),
        task: currentTask?.snapshot(), retryImport, retrySave, delegate,
        continueTask() {
            if (running.current || !currentTask?.snapshot() || currentTask.snapshot()?.retrySave) return;
            const draft = snapshotDraft();
            if (draft) void sendDraft(draft, signal).catch(() => {});
        },
        async removeChat(id: string) {
            if (!await history.remove(id)) return;
            tasks.current.delete(id);
            await ctx.models.archiveAgentSession?.({ nodeId: ctx.node.id, threadId: id }).catch(() => setSettingsError("会话绑定未能移除"));
        },
        agentSession, missingSession: session?.missing,
        fromRecord: conversation.last?.record,
        restoreDraft(turn: SketchupTurn) {
            if (running.current || prompt || uploads.length || uploading) return;
            setUploads(savedAttachments(turn).filter(item => item.source === "upload"));
            setPrompt(turn.mentionDraft ?? turn.prompt);
            setReferenceError("");
        },
        models, model, selectedModel, setModel: (value: string) => { setSettingsError(""); setModel(value); }, settings, settingsError, settingsSaving: settingsSaving || agentSession.saving,
        compactNotice, compact, canCompact: contextTurns.length > 2 && history.canSend && !uploading, refreshSettings: () => undefined,
        async updateSettings(patch: Parameters<typeof ctx.models.setTextAgentSettings>[0]["patch"]) {
            if (!ctx.models.setTextAgentSettings || !selectedModel || running.current || settingsSaving) return;
            setSettingsSaving(true);
            setSettingsError("");
            try { await ctx.models.setTextAgentSettings({ model: selectedModel, patch }); }
            catch (error) { if (!signal.aborted) setSettingsError(`模型设置未保存：${errorText(error)}`); }
            finally { if (!signal.aborted) setSettingsSaving(false); }
        },
        prompt, setPrompt(value: string) { setPrompt(value); setReferenceError(""); }, promptReferences: [...promptSources.values()], textReferences, turns, history, status, liveTurn, references, snapshot: agentSnapshot && withConversation(agentSnapshot, conversation.queue, history.active?.origin),
        uploading, referenceError, signal, images: ctx.images, media: ctx.media, readAttachmentFile: ctx.plugin.files.read, removeReferenceNode,
        async selectChat(id: string | null, keepDraft = false) {
            if (uploading || !await history.select(id)) return false;
            if (!keepDraft && !conversation.restore(id)) { setPrompt(""); setUploads([]); }
            setHiddenDefaults(new Map());
            setReferenceError("");
            setCompactNotice("");
            return true;
        },
        goalDraft: () => ({ text: "继续当前目标。", attachments: [], textReferences: [], selectedModel, codexDraft: undefined, resumeGoal: true }),
        snapshotDraft,
        sendDraft,
        isRunning: history.anyRunning,
        stop: () => options.inline?.agentRuns?.stop ? options.inline.agentRuns.stop(history.selected) : running.current?.abort(new Error("用户停止了 SketchUp Agent 任务")),
        submit() {
            if ((!prompt.trim() && !references.length) || running.current) return;
            const draft = snapshotDraft();
            if (draft) void sendDraft(draft, signal).catch(() => {});
        },
        retry: (turn: SketchupTurn) => {
            if (running.current || turn.retryable !== true) return;
            void start(turn.prompt, signal, savedAttachments(turn), selectedModel, turn.textReferences ?? [], true).catch(() => {});
        },
        fileTypes: options.uploadReferences ? agentCanvasAttachmentAccept : `image/*,.dxf,.skp,.glb,${documentAccept}`,
        addFiles,
        removeReference(ref: AgentAttachment) {
            setReferenceError("");
            if (ref.source === "upstream" && ref.nodeId) {
                removeReferenceNode(ref.nodeId);
            } else if (ref.source === "upload") {
                setUploads(list => list.filter(item => item.id !== ref.id));
            } else if (ref.source === "current") {
                setHiddenDefaults(current => markAgentAttachments(current, [ref], "removed"));
            }
        },
    };
}



export type SketchupAgent = ReturnType<typeof useSketchupAgent>;
