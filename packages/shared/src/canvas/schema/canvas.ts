import { z } from "zod";
import { pluginJsonSchema, projectDomainDeclarationSchema, type PluginJsonValue } from "../../plugins.js";

export enum CanvasNodeType {
    Image = "image", Text = "text", Video = "video", Audio = "audio", File = "file", Group = "group", Config = "config",
}
export type CanvasNodeTypeId = CanvasNodeType | (string & {});
export const positionSchema = z.object({ x: z.number().finite(), y: z.number().finite() });
export type Position = z.infer<typeof positionSchema>;
export const nodeStatusSchema = z.enum(["idle", "success", "loading", "error"]);
export type CanvasNodeStatus = z.infer<typeof nodeStatusSchema>;
export const generationModeSchema = z.enum(["text", "image", "video", "audio"]);
export type CanvasGenerationMode = z.infer<typeof generationModeSchema>;
export type CanvasImageGenerationType = "generation" | "edit";
export const nodeTextSchema = z.object({ id: z.string(), status: nodeStatusSchema, errorDetails: z.string().optional(), content: z.string() });
export type CanvasNodeText = z.infer<typeof nodeTextSchema>;
export const nodeMediaResultSchema = z.object({
    id: z.string(), content: z.string().optional(), storageKey: z.string().optional(),
    naturalWidth: z.number().optional(), naturalHeight: z.number().optional(),
    bytes: z.number().optional(), mimeType: z.string().optional(), durationMs: z.number().optional(),
});
export type CanvasNodeMediaResult = z.infer<typeof nodeMediaResultSchema>;
const mediaKindSchema = z.enum(["image", "video", "audio"]);
export const canvasMediaReferenceSchema = z.union([
    z.object({ kind: mediaKindSchema, storageKey: z.string().min(1) }).strict(),
    z.object({ kind: mediaKindSchema, url: z.string().min(1) }).strict(),
]);
export type CanvasMediaReference = z.infer<typeof canvasMediaReferenceSchema>;
export const videoTrimSchema = z.object({ start: z.number().finite().nonnegative(), end: z.number().finite().positive() }).strict();
export type CanvasVideoTrim = z.infer<typeof videoTrimSchema>;
export const imageGenerationSnapshotSchema = z.object({
    generationType: z.enum(["generation", "edit"]), prompt: z.string(), model: z.string(),
    size: z.string(), quality: z.string(), background: z.string(), systemPrompt: z.string().optional(),
    references: z.array(canvasMediaReferenceSchema),
});
export type CanvasImageGenerationSnapshot = z.infer<typeof imageGenerationSnapshotSchema>;
export const imageFileSchema = z.object({
    id: z.string(), status: nodeStatusSchema, errorDetails: z.string().optional(), content: z.string(),
    storageKey: z.string().optional(), naturalWidth: z.number(), naturalHeight: z.number(), bytes: z.number(), mimeType: z.string(),
});
export type CanvasImageFile = z.infer<typeof imageFileSchema>;
const layerTextSchema = z.object({
    index: z.number().int().nonnegative(), text: z.string(), family: z.string(), size: z.number().finite().positive(),
    weight: z.string(), italic: z.boolean(), fill: z.string(), spacing: z.number().finite(), anchor: z.string(),
});
export type CanvasImageLayerText = z.infer<typeof layerTextSchema>;
const imageLayerSchema = z.object({
    id: z.string(), sourceId: z.string(), name: z.string(), kind: z.enum(["background", "image", "text", "shape"]),
    visible: z.boolean(), locked: z.boolean(), x: z.number().finite(), y: z.number().finite(),
    width: z.number().finite().positive(), height: z.number().finite().positive(), scale: z.number().min(0.1).max(4), opacity: z.number().min(0).max(1),
    crop: z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().positive(), height: z.number().positive() }),
    svg: z.string().optional(), texts: z.array(layerTextSchema),
});
export type CanvasImageLayer = z.infer<typeof imageLayerSchema>;
export const layerEditorStateSchema = z.object({ width: z.number().int().positive(), height: z.number().int().positive(), layers: z.array(imageLayerSchema) });
export type CanvasLayerEditorState = z.infer<typeof layerEditorStateSchema>;
export const nodeImageSchema = imageFileSchema.extend({
    generation: imageGenerationSnapshotSchema.optional(),
    pack: z.object({ images: z.array(imageFileSchema).min(1), original: layerEditorStateSchema.optional(), editor: layerEditorStateSchema.optional(), editorFiles: z.array(imageFileSchema).optional() }).optional(),
});
export type CanvasNodeImage = z.infer<typeof nodeImageSchema>;
export const webVideoTaskSchema = z.object({
    projectId: z.string().min(1), nodeId: z.string().min(1), sourceId: z.string().min(1), runId: z.string().min(1), id: z.string().min(1),
    model: z.string().refine((value) => {
        const separator = value.indexOf("::");
        return separator > 0 && separator + 2 < value.length;
    }),
    scriptId: z.string().min(1), script: z.string().min(1), paused: z.boolean(),
}).strict();
export type CanvasWebVideoTask = z.infer<typeof webVideoTaskSchema>;
export function sameCanvasVideoRun(a: CanvasWebVideoTask, b: CanvasWebVideoTask) {
    return a.projectId === b.projectId && a.nodeId === b.nodeId && a.sourceId === b.sourceId && a.runId === b.runId &&
        a.id === b.id && a.model === b.model && a.scriptId === b.scriptId && a.script === b.script;
}
export function isWebVideoTaskOwner(projectId: string, node: { readonly id: string; readonly type: string }, binding: CanvasWebVideoTask): boolean {
    return node.type === CanvasNodeType.Video && binding.nodeId === node.id && binding.projectId === projectId;
}
export const nativeNodeTypes = { cad: "autocad:drawing", sketchup: "sketchup:model" } as const;

export function nativeOriginal({ type, metadata }: { type: string; metadata?: Readonly<Record<string, unknown>> }) {
    const cad = type === nativeNodeTypes.cad;
    if (!metadata || !cad && type !== nativeNodeTypes.sketchup) return;
    const name = cad ? metadata.autocadName : metadata.sketchupName;
    const slot = cad ? metadata.autocadSlot : metadata.sketchupSlot;
    if (typeof name !== "string" || /[\\/]/.test(name) || !(cad ? /\.(dwg|dxf)$/i : /\.skp$/i).test(name)) return;
    if (typeof slot !== "string" || !slot || !Array.isArray(metadata.attachments)) return;
    const storageKey: unknown = metadata.attachments.find(item => item?.slot === slot)?.storageKey;
    if (typeof storageKey === "string" && storageKey) return { name, storageKey };
}

export const nodeMetadataSchema = z.object({
    content: z.string().optional(),
    composerContent: z.string().optional(),
    prompt: z.string().optional(),
    status: nodeStatusSchema.optional(),
    errorDetails: z.string().optional(),
    fontSize: z.number().optional(),
    generationMode: generationModeSchema.optional(),
    generationType: z.enum(["generation", "edit"]).optional(),
    model: z.string().optional(),
    reasoningEffort: z.enum(["auto", "low", "medium", "high", "xhigh"]).optional(),
    size: z.string().optional(),
    quality: z.string().optional(),
    background: z.string().optional(),
    count: z.number().optional(),
    textCount: z.number().optional(),
    texts: z.array(nodeTextSchema).optional(),
    primaryTextId: z.string().optional(),
    textReplaceIds: z.array(z.string()).optional(),
    mediaResults: z.array(nodeMediaResultSchema).optional(),
    primaryMediaId: z.string().optional(),
    mediaRegenerate: z.enum(["append", "overwrite"]).optional(),
    seconds: z.string().optional(),
    vquality: z.string().optional(),
    generateAudio: z.string().optional(),
    watermark: z.string().optional(),
    videoMode: z.string().optional(),
    audioVoice: z.string().optional(),
    audioFormat: z.string().optional(),
    audioSpeed: z.string().optional(),
    audioInstructions: z.string().optional(),
    references: z.array(canvasMediaReferenceSchema).optional(),
    attachments: z.array(z.object({ slot: z.string(), storageKey: z.string() })).optional(),
    autocadName: z.string().optional(),
    autocadSlot: z.string().optional(),
    autocadDxfSlot: z.string().optional(),
    sketchupName: z.string().optional(),
    sketchupSlot: z.string().optional(),
    nativePreviewError: z.string().optional(),
    mediaKind: mediaKindSchema.optional(),
    naturalWidth: z.number().optional(),
    naturalHeight: z.number().optional(),
    freeResize: z.boolean().optional(),
    keepMediaFrame: z.boolean().optional(),
    images: z.array(nodeImageSchema).optional(),
    layerSplitSource: imageFileSchema.optional(),
    primaryImageId: z.string().optional(),
    imageReplaceIds: z.array(z.string()).optional(),
    storageKey: z.string().optional(),
    mimeType: z.string().optional(),
    bytes: z.number().optional(),
    durationMs: z.number().optional(),
    videoTrim: videoTrimSchema.optional(),
    upscale: z.object({
        sourceId: z.string(), slotId: z.string().optional(), duration: z.number().finite().positive().optional(),
        width: z.number().int().positive(), height: z.number().int().positive(),
        mode: z.enum(["ai", "standard"]), algorithm: z.enum(["high", "bilinear", "nearest"]),
        targetLongEdge: z.union([z.literal(1920), z.literal(2560), z.literal(3840), z.literal(7680)]),
    }).optional(),
    tasks: z.array(z.object({ taskId: z.string(), projectId: z.string(), nodeId: z.string(), slotId: z.string().optional(), sourceId: z.string() })).optional(),
    webImageWrites: z.array(z.object({
        projectId: z.string(), nodeId: z.string(), storageKey: z.string().startsWith("image:"),
        slotId: z.string().optional(), memberId: z.string().optional(), kind: z.enum(["generate", "retry", "self"]),
    })).optional(),
    webVideoSubmissionId: z.string().min(1).optional(),
    webVideoTask: webVideoTaskSchema.optional(),
    groupId: z.string().optional(),
    interactive: z.boolean().optional(),
    panelPinned: z.boolean().optional(),
    imageOutputNodeId: z.string().optional(),
    imageGenerationSourceId: z.string().optional(),
}).passthrough();
export type CanvasNodeMetadata = z.infer<typeof nodeMetadataSchema>;
export type CanvasWebImageWrite = NonNullable<CanvasNodeMetadata["webImageWrites"]>[number];
export type CanvasTaskBinding = NonNullable<CanvasNodeMetadata["tasks"]>[number];

export function isCanvasTaskBinding(projectId: string | undefined, node: { id: string; metadata?: { images?: readonly { id: string }[]; texts?: readonly { id: string }[] } }, binding: CanvasTaskBinding): boolean {
    return binding.projectId === projectId && binding.nodeId === node.id && (binding.slotId === undefined || !!node.metadata?.images?.some((item) => item.id === binding.slotId) || !!node.metadata?.texts?.some((item) => item.id === binding.slotId));
}

export const canvasNodeSchema = z.object({
    id: z.string(), type: z.string(), title: z.string(), position: positionSchema,
    width: z.number().finite().positive(), height: z.number().finite().positive(), metadata: nodeMetadataSchema.optional(),
});
export type CanvasNodeData = z.infer<typeof canvasNodeSchema>;
export const connectionSchema = z.object({ id: z.string(), fromNodeId: z.string(), toNodeId: z.string(), uploadedReference: z.boolean().optional(), excludedNodeIds: z.array(z.string()).optional() });
export type CanvasConnection = z.infer<typeof connectionSchema>;
export const canvasGraphSchema = z.object({ nodes: z.array(canvasNodeSchema), connections: z.array(connectionSchema) });
export type CanvasGraph = z.infer<typeof canvasGraphSchema>;
// 校验 JSON 形状，但保留插件的原始键，包括 JSON 中合法的 __proto__。
export const pluginProjectValueSchema = z.custom<PluginJsonValue>((value) => pluginJsonSchema.safeParse(value).success);
export const pluginProjectResourceSchema = z.object({ slot: z.string().min(1), collection: z.literal("plugin-files"), owner: z.string().min(1), key: z.string().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/).optional() }).strict();
export type PluginProjectResource = z.infer<typeof pluginProjectResourceSchema>;
export const pluginProjectDomainRecordSchema = z.object({
    owner: z.string().min(1), packageName: z.string().min(1).optional(),
    domain: projectDomainDeclarationSchema.shape.id,
    dataVersion: projectDomainDeclarationSchema.shape.dataVersion,
    value: pluginProjectValueSchema,
    resources: z.array(pluginProjectResourceSchema).refine((resources) => new Set(resources.map((resource) => resource.slot)).size === resources.length, "DUPLICATE_RESOURCE_SLOT"),
}).strict().refine((record) => record.resources.every((resource) => resource.owner === record.owner && (!record.packageName || resource.sha256 !== undefined)), "RESOURCE_OWNER_OR_DIGEST_MISMATCH");
export type PluginProjectDomainRecord = z.infer<typeof pluginProjectDomainRecordSchema>;
const pluginDomainsSchema = z.array(pluginProjectDomainRecordSchema).refine((records) => new Set(records.map(({ owner, domain }) => JSON.stringify([owner, domain]))).size === records.length, "DUPLICATE_PROJECT_DOMAIN");
export const pluginStandaloneWorkSchema = z.object({
    workId: z.string().min(1), owner: z.string().min(1), packageName: z.string().min(1).optional(), title: z.string().min(1), pluginDomains: pluginDomainsSchema,
}).strict();
export type PluginStandaloneWork = z.infer<typeof pluginStandaloneWorkSchema>;
export const canvasDocumentSchema = canvasGraphSchema.extend({
    schemaVersion: z.literal(1), id: z.string(), title: z.string(), createdAt: z.string(), updatedAt: z.string(),
    pluginDomains: pluginDomainsSchema.optional(),
}).passthrough();
export type CanvasDocument = z.infer<typeof canvasDocumentSchema>;
