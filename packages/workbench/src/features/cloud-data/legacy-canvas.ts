import { z } from "zod";
import { canvasDocumentSchema, canvasNodeSchema, nodeMetadataSchema, nodeImageSchema, canvasMediaReferenceSchema, generationModeSchema, type CanvasDocument } from "@infinite-canvas/shared/canvas/schema/canvas";
import { archiveResourceId, archiveResources, type ArchiveResource } from "@infinite-canvas/shared/work-archive";
import { assertPortableData } from "./contracts";

// ca8c885 的已知快照；本地扩展防止尚未合入画布 schema 的分支 parse 时剥离它。
const snapshotSchema = z.object({
    generationType: z.enum(["generation", "edit"]), prompt: z.string(), model: z.string(),
    size: z.string(), quality: z.string(), background: z.string(), systemPrompt: z.string().optional(),
    references: z.array(canvasMediaReferenceSchema),
}).strict();
const imageSchema = nodeImageSchema.extend({ generation: snapshotSchema.optional() });
export const portableCanvasNodeSchema = canvasNodeSchema.extend({ metadata: nodeMetadataSchema.extend({ images: z.array(imageSchema).optional() }).optional() });
const recipeSchema = z.object({
    kind: z.enum(["trim", "merge"]), ids: z.array(z.string().min(1)),
    range: z.object({ start: z.number().finite().nonnegative(), end: z.number().finite().nonnegative() }).strict().refine(({ start, end }) => end > start).optional(),
}).strict();
const object = (value: unknown): Record<string, unknown> => z.record(z.unknown()).parse(value);

function legacyReference(input: unknown) {
    const value = z.string().min(1).parse(input);
    if (/^(image|video|audio|video-reference|audio-reference|file):/.test(value)) {
        if (value.startsWith("file:")) throw new Error("旧附件类型无法确认，请在旧版导出恢复");
        return canvasMediaReferenceSchema.parse({ kind: value.startsWith("image:") ? "image" : /^(audio|audio-reference):/.test(value) ? "audio" : "video", storageKey: value });
    }
    if (!/^https?:\/\//i.test(value) && !/^data:image\//i.test(value)) throw new Error("旧参考地址不可恢复，请补齐原件");
    assertPortableData(value);
    return canvasMediaReferenceSchema.parse({ kind: "image", url: value });
}

/** 只接受旧版明确定义的节点；ID、视频配方的 ID 顺序和生成参数不重建。 */
export function convertLegacyCanvasNode(input: unknown) {
    const node = object(input), raw = node.metadata === undefined ? {} : object(node.metadata);
    if (!["text", "image", "video", "audio", "group", "config", "video-edit:editor"].includes(String(node.type))) throw new Error("旧画布包含不支持的节点，请在旧版导出恢复");
    const type = node.type;
    if (type === "config") raw.generationMode = generationModeSchema.parse(raw.generationMode ?? "image");
    const metadata = Object.fromEntries(Object.keys(nodeMetadataSchema.shape).filter((key) => key in raw && !["references", "images", "tasks", "webImageWrites", "webVideoTask", "webVideoSubmissionId", "attachments", "errorDetails"].includes(key)).map((key) => [key, raw[key]]));
    if (node.type === "video-edit:editor" && raw.videoEditRecipe !== undefined) metadata.videoEditRecipe = recipeSchema.parse(raw.videoEditRecipe);
    if (metadata.status === "loading") metadata.status = "idle";
    if (["image", "video", "audio"].includes(String(type)) && metadata.storageKey) metadata.content = "";
    if (raw.references !== undefined) metadata.references = z.array(z.unknown()).parse(raw.references).map(legacyReference);
    if (raw.images !== undefined) metadata.images = z.array(z.unknown()).parse(raw.images).map((input) => {
        const image = object(input);
        const generation = image.generation === undefined ? undefined : object(image.generation);
        return imageSchema.parse({ ...image, errorDetails: undefined,
            ...(image.storageKey ? { content: "" } : {}), ...(image.status === "loading" && { status: "idle" }),
            ...(generation && { generation: snapshotSchema.parse({ ...generation, references: z.array(z.unknown()).parse(generation.references).map(legacyReference) }) }),
        });
    });
    const parsed = portableCanvasNodeSchema.parse({ ...node, type, metadata });
    assertPortableData(parsed);
    return parsed;
}

export function parsePortableCanvasDocument(input: unknown): CanvasDocument {
    const value = object(input);
    const nodes = z.array(z.unknown()).parse(value.nodes).map((node) => portableCanvasNodeSchema.parse(node));
    const document = canvasDocumentSchema.parse({ ...value, nodes });
    return { ...document, nodes };
}

/** 补充旧 shared 尚未枚举的每图快照引用；合入画布更新后按共享 resource ID 去重。 */
export function portableCanvasResources(document: CanvasDocument): ArchiveResource[] {
    const refs = archiveResources({ kind: "canvas", document, threads: [] });
    for (const node of document.nodes) for (const image of portableCanvasNodeSchema.parse(node).metadata?.images ?? []) {
        for (const ref of image.generation?.references ?? []) if ("storageKey" in ref) {
            const resource: ArchiveResource = { collection: ref.kind === "image" ? "images" : "media", key: ref.storageKey };
            refs.set(archiveResourceId(resource), resource);
        }
    }
    return [...refs.values()];
}
