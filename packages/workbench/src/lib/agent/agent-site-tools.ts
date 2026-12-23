import { tool, zodSchema } from "ai";
import { z } from "zod";
import { toolInputSchemas } from "@infinite-canvas/shared/canvas/tools/schemas";
import { loadProjects, ownerOf } from "@workbench/stores/use-creative-project-store";
import { assetsFor, linkExisting } from "@workbench/services/projects/assets";
import type { CreativeProject } from "@infinite-canvas/shared/creative-project";
import { fetchPrompts } from "@workbench/services/api/prompts";
import type { CanvasDelivery } from "@workbench/services/agent/artifacts";
import type { ArtifactScope } from "@infinite-canvas/shared/agent-artifact";
import type { CanvasAgentOp } from "@infinite-canvas/shared/canvas/tools/types";
import { sketchupImageSource } from "./sketchup-source";
import { saveMediaAsset, verifySavedImage } from "@workbench/services/asset-upload";
import { nanoid } from "nanoid";
import { useAgentStore } from "@workbench/stores/use-agent-store";
import { fitNodeSize } from "@workbench/lib/canvas/canvas-node-size";
import { audioMetadata, getCanvasNodeCreationSpec, imageMetadata, videoMetadata } from "@workbench/lib/canvas/canvas-node-factory";
import { toCanvasAssetInput } from "@workbench/lib/asset-utils";
import { createImageThumbnail } from "@workbench/lib/image-thumbnail";
import { blobToDataUrl, readImageBlob } from "@workbench/services/image-storage";
import { CanvasNodeType } from "@infinite-canvas/shared/canvas/schema/canvas";
import { nextCanvasX } from "@infinite-canvas/shared/canvas/tools/tools";
import type { CanvasAgentSnapshot } from "@workbench/lib/canvas/canvas-agent-ops";
import { flushAssetWrites, useAssetStore, type Asset } from "@workbench/stores/use-asset-store";
import { modelOptionLabel, selectableModelsByCapability, useConfigStore } from "@workbench/stores/use-config-store";
import { readWorkbenchStatus, type GenerationStatus } from "@workbench/services/generation-records";

export const SITE_TOOL_NAMES = [
    "canvas_list_models",
    "canvas_list_references",
    "canvas_insert_media",
    "canvas_view_image",
    "generation_get_status",
    "prompts_search",
    "assets_list",
    "assets_add",
] as const;

export type SiteToolName = (typeof SITE_TOOL_NAMES)[number];

export function isSiteTool(name: string): name is SiteToolName {
    return (SITE_TOOL_NAMES as readonly string[]).includes(name);
}

type SiteToolInput = Record<string, unknown>;
type SiteToolContext = { delivery?: CanvasDelivery; retained?: import("@workbench/stores/use-agent-store").AgentCanvasContext; sessionId?: string; canvasSnapshot?: CanvasAgentSnapshot | null; signal?: AbortSignal };
type GenerationStatusItem = { id: string; source: "canvas" | "image" | "video" | "audio"; status: GenerationStatus; kind?: string; taskIds?: string[]; title?: string; updatedAt?: string; successCount?: number; failCount?: number; error?: string };

export type ArtifactReader = (id: string) => Promise<File>;

// 内置工具持有本轮的交付表；外部 MCP 仍使用原来的素材协议。
export function agentAssetTool(context: () => SiteToolContext | undefined, read?: ArtifactReader) {
    return tool({
        description: "向「我的素材」添加素材。文本传 content；本地图片先用 artifact_register 登记，再传返回的 id 作为 artifactId；可用 artifact_list 查询。网络图片只传 HTTP(S) imageUrl。两者互斥，不接受 Base64 或磁盘路径。",
        inputSchema: zodSchema(toolInputSchemas.assets_add.extend({ artifactId: z.string().min(1).optional() })),
        execute: async (input, { abortSignal }) => {
            const ctx = context();
            if (!ctx) return { ok: false, error: "当前画布已切换，请重新读取目标画布后继续。" };
            const signal = ctx.signal && abortSignal ? AbortSignal.any([ctx.signal, abortSignal]) : ctx.signal ?? abortSignal;
            signal?.throwIfAborted();
            const { artifactId, imageUrl, kind } = input;
            if (kind === "image" && (artifactId !== undefined) === (imageUrl !== undefined)) {
                return { ok: false, error: "图片必须且只能提供 artifactId 或 imageUrl 其中之一。" };
            }
            if (imageUrl !== undefined && !/^https?:\/\//i.test(imageUrl.trim())) {
                return { ok: false, error: "imageUrl 仅接受 HTTP(S) 地址。不要传 Base64 或路径，请用 artifact_register 登记图片，再传 artifactId。" };
            }
            let imageFile: File | undefined;
            if (artifactId !== undefined) {
                if (kind !== "image" || !read) return { ok: false, error: "当前操作不支持引用交付图片。" };
                try { imageFile = await read(artifactId); }
                catch {
                    signal?.throwIfAborted();
                    return { ok: false, error: "本对话中未找到该文件或原件已损坏，请用 artifact_list 核对或重新登记原件。" };
                }
                if (!/^image\/(png|jpeg|gif|webp|avif)$/.test(imageFile.type)) return { ok: false, error: "请使用 PNG、JPEG、GIF、WebP 或 AVIF 图片原件。" };
            }
            try {
                const result = await runSiteTool("assets_add", { ...input, imageFile }, { ...ctx, signal });
                return { ok: true, result };
            } catch {
                signal?.throwIfAborted();
                return { ok: false, error: imageFile ? "交付图片解码、保存或原件校验失败，请检查原图及存储位置。" : "写入素材失败，请检查标题、内容或图片地址。" };
            }
        },
    });
}

export async function runSiteTool(name: SiteToolName, input: SiteToolInput, context: SiteToolContext = {}): Promise<unknown> {
    const canvasId = context.canvasSnapshot?.projectId;
    if (canvasId || context.sessionId) await loadProjects();
    const project = canvasId ? ownerOf(`canvas:${canvasId}`) : context.sessionId ? ownerOf(`session:${context.sessionId}`) : undefined;
    switch (name) {
        case "canvas_list_models": {
            const { config } = useConfigStore.getState();
            const capabilities = input.capability ? [input.capability as "text" | "image" | "video" | "audio"] : ["text", "image", "video", "audio"] as const;
            const keyword = (input.keyword as string | undefined)?.toLowerCase();
            return { models: capabilities.flatMap((capability) => selectableModelsByCapability(config, capability).map((id) => ({ id, capability, label: modelOptionLabel(config, id), selected: config[`${capability}Model`] === id }))).filter((model) => !keyword || model.label.toLowerCase().includes(keyword)) };
        }
        case "canvas_list_references": {
            if (!context.canvasSnapshot) throw new Error("CANVAS_NOT_OPEN");
            const { useAgentChatStore, agentHistoryReady } = await import("@workbench/stores/use-agent-chat-store");
            await agentHistoryReady;
            const images = useAgentChatStore.getState().threads.filter((thread) => thread.projectId === context.canvasSnapshot?.projectId).flatMap((thread) => thread.items.flatMap((item) => item.images ?? []));
            return [...new Map(images.map((image) => [image.storageKey, image])).values()].slice(-50);
        }
        case "canvas_insert_media": {
            if (Boolean(input.assetId) === Boolean(input.storageKey) || (input.artifactId && !input.assetId)) throw new Error("INVALID_ARGUMENTS");
            const original = context.retained ?? useAgentStore.getState().canvasContext;
            const projectId = context.canvasSnapshot?.projectId;
            if (!projectId || original?.snapshot.projectId !== projectId) throw new Error("CANVAS_CHANGED");
            const signal = context.signal ? AbortSignal.any([original.signal, context.signal]) : original.signal;
            signal.throwIfAborted();
            let media: ReturnType<typeof assetNode>;
            let source: ArtifactScope | undefined;
            if (input.assetId) {
                const asset = assetsFor(project).find((item) => item.id === input.assetId);
                if (!asset) throw new Error("ASSET_NOT_FOUND");
                const item = context.delivery?.assetSource(asset.id, input.artifactId as string | undefined);
                if (item) {
                    if (asset.kind !== "image") throw Error("ARTIFACT_IMAGE_MISMATCH");
                    try { await verifySavedImage(asset.data.storageKey, item.digest); }
                    catch { throw Error("ARTIFACT_IMAGE_MISMATCH"); }
                    signal.throwIfAborted();
                    source = item.scope;
                }
                media = assetNode(asset);
            } else {
                const { useAgentChatStore, agentHistoryReady } = await import("@workbench/stores/use-agent-chat-store");
                await agentHistoryReady;
                signal.throwIfAborted();
                const image = useAgentChatStore.getState().threads.filter((thread) => thread.projectId === projectId).flatMap((thread) => thread.items.flatMap((item) => item.images ?? [])).find((image) => image.storageKey === input.storageKey);
                if (!image) throw new Error("REFERENCE_IMAGE_MISSING");
                media = imageNode(image.name, image);
            }
            const current = context.retained ?? useAgentStore.getState().canvasContext;
            if (current?.applyOps !== original.applyOps || current.snapshot.projectId !== projectId) throw new Error("CANVAS_CHANGED");
            const id = nanoid();
            const sourceNodeId = sketchupImageSource(source, projectId, current.snapshot.nodes);
            const ops: CanvasAgentOp[] = [{ type: "add_node", id, ...media, title: input.title as string | undefined ?? media.title, position: { x: input.x as number | undefined ?? nextCanvasX(current.snapshot), y: input.y as number | undefined ?? 0 } }];
            // referenceNodeIds 会覆盖指定坐标，改为同一事务内单独连线。
            if (sourceNodeId) ops.push({ type: "connect_nodes", fromNodeId: sourceNodeId, toNodeId: id });
            const next = await current.applyOps(ops);
            signal.throwIfAborted();
            const active = context.retained ?? useAgentStore.getState().canvasContext;
            if (active?.applyOps !== current.applyOps || active.snapshot.projectId !== projectId) throw new Error("CANVAS_CHANGED");
            if (!context.retained) useAgentStore.getState().setCanvasContext({ ...current, snapshot: next });
            if (sourceNodeId && !next.connections.some(edge => edge.fromNodeId === sourceNodeId && edge.toNodeId === id)) throw Error("SKETCHUP_SOURCE_INVALID");
            return { nodeId: id, ...(sourceNodeId && { sourceNodeId }), nodeType: media.nodeType, ...("width" in media ? { width: media.width, height: media.height } : {}) };
        }
        case "canvas_view_image": {
            if (Boolean(input.nodeId) === Boolean(input.storageKey)) throw new Error("INVALID_ARGUMENTS");
            if (input.storageKey) {
                if (project) {
                    const { useAgentChatStore, agentHistoryReady } = await import("@workbench/stores/use-agent-chat-store");
                    await agentHistoryReady;
                    const referenced = useAgentChatStore.getState().threads.some(thread => thread.projectId === canvasId &&
                        thread.items.some(item => item.images?.some(image => image.storageKey === input.storageKey)));
                    if (!referenced && !assetsFor(project).some(asset => asset.kind === "image" && asset.data.storageKey === input.storageKey)) throw new Error("REFERENCE_IMAGE_MISSING");
                }
                return { storageKey: input.storageKey };
            }
            const node = context.canvasSnapshot?.nodes.find((item) => item.id === input.nodeId);
            if (!node) throw new Error("NODE_NOT_FOUND");
            if ((node.type === "autocad:drawing" || node.type === "sketchup:model") && node.metadata?.mediaKind === "image" && typeof node.metadata.storageKey === "string") {
                return { storageKey: node.metadata.storageKey };
            }
            const images = node.metadata?.images as Array<{ status?: string; storageKey?: string }> | undefined;
            const storageKey = node.type === "image" ? node.metadata?.storageKey as string | undefined ?? images?.find((image) => image.status === "success" && image.storageKey)?.storageKey : undefined;
            if (!storageKey) throw new Error("INVALID_ARGUMENTS");
            return { storageKey };
        }
        case "generation_get_status":
            return getGenerationStatus(input, context, project);
        case "prompts_search":
            return searchPrompts(input);
        case "assets_list":
            return listAssets(input, project);
        case "assets_add": {
            const result = await addAsset(input, context.signal, project);
            if (result.kind === "image") context.delivery?.recordAsset(result.id, input.artifactId as string | undefined);
            return result;
        }
        default:
            throw new Error(`未知工具：${name}`);
    }
}

function imageNode(title: string, image: Parameters<typeof imageMetadata>[0]) {
    const { width, height, metadata } = getCanvasNodeCreationSpec(CanvasNodeType.Image);
    return { nodeType: CanvasNodeType.Image, title, width, height, metadata: { ...metadata, ...imageMetadata(image) } };
}

/** 把素材转换为画布新增节点的参数。 */
function assetNode(asset: Asset) {
    const item = toCanvasAssetInput(asset);
    if (item.kind === "text") return { nodeType: "text" as const, title: item.title, metadata: { content: item.content, status: "success" as const } };
    if (item.kind === "image") return imageNode(item.title, item);
    if (item.kind === "video") return { nodeType: "video" as const, title: item.title, ...fitNodeSize(item.width || 640, item.height || 360, 420, 420), metadata: videoMetadata(item) };
    return { nodeType: "audio" as const, title: item.title, metadata: audioMetadata(item) };
}

/** 读取长边不超过 1024 的图片，供模型查看，不写入对话记录。 */
export async function readViewImage(storageKey: string, signal?: AbortSignal) {
    const blob = await readImageBlob(storageKey, undefined, { signal });
    const image = await createImageThumbnail(blob, 1024) ?? blob;
    const dataUrl = await blobToDataUrl(image);
    return { mimeType: image.type, data: dataUrl.slice(dataUrl.indexOf(",") + 1) };
}

async function getGenerationStatus(input: SiteToolInput, { canvasSnapshot, signal }: SiteToolContext, project?: CreativeProject) {
    const scope = input.scope === "canvas" || input.scope === "image" || input.scope === "video" ? input.scope : "all";
    const taskId = typeof input.taskId === "string" ? input.taskId : "";
    const nodeIds = new Set(Array.isArray(input.nodeIds) ? input.nodeIds.filter((id): id is string => typeof id === "string") : []);
    const limit = Math.max(1, Math.min(100, Math.floor(Number(input.limit)) || 20));
    const tasks: GenerationStatusItem[] = [];
    const includeCanvas = (scope === "all" || scope === "canvas") && (!taskId || nodeIds.size > 0);
    const includeWorkbench = !nodeIds.size || Boolean(taskId);

    if (includeCanvas && canvasSnapshot) {
        canvasSnapshot.nodes.forEach((node) => {
            const status = normalizeCanvasGenerationStatus(node.metadata?.status);
            if (!status || (nodeIds.size && !nodeIds.has(node.id))) return;
            const metadata = node.metadata || {};
            if (!nodeIds.size && status !== "running" && status !== "failed" && !metadata.generationType && !metadata.model) return;
            tasks.push({ id: node.id, source: "canvas", status, kind: node.type, title: node.title, error: status === "failed" ? "生成未完成，请检查生成设置后重试。" : undefined });
        });
    }

    if (includeWorkbench && scope !== "canvas") {
        const kinds = scope === "all" ? ["image", "video"] as const : [scope] as const;
        const records = await Promise.all(kinds.map((kind) => readWorkbenchStatus(kind, taskId || undefined, signal,
            session => ownerOf(`session:${session}`)?.id === project?.id)));
        tasks.push(...records.flat());
    }

    tasks.sort((a, b) => generationStatusOrder(a.status) - generationStatusOrder(b.status) || (b.updatedAt || "").localeCompare(a.updatedAt || ""));
    const summary: Record<GenerationStatus, number> = { idle: 0, queued: 0, running: 0, succeeded: 0, failed: 0, paused: 0, interrupted: 0, cancelled: 0 };
    tasks.forEach((task) => (summary[task.status] += 1));
    return { total: tasks.length, summary, tasks: tasks.slice(0, limit) };
}

function generationStatusOrder(status: GenerationStatus) {
    return status === "running" ? 0 : status === "queued" ? 1 : 2;
}

function normalizeCanvasGenerationStatus(status: unknown): GenerationStatus | null {
    if (status === "idle") return "idle";
    if (status === "loading") return "running";
    if (status === "success") return "succeeded";
    if (status === "error") return "failed";
    return null;
}

async function searchPrompts(input: SiteToolInput) {
    const page = Math.max(1, Math.floor(Number(input.page)) || 1);
    const pageSize = Math.max(1, Math.min(50, Math.floor(Number(input.pageSize)) || 20));
    const tags = Array.isArray(input.tags) ? input.tags.filter((tag): tag is string => typeof tag === "string") : [];
    const result = await fetchPrompts({ keyword: String(input.keyword || ""), category: String(input.category || "全部"), tag: tags, page, pageSize });
    return {
        total: result.total,
        page,
        pageSize,
        items: result.items.map((prompt) => ({ id: prompt.id, title: prompt.title, prompt: prompt.prompt, category: prompt.category, tags: prompt.tags })),
    };
}

export function listAssets(input: SiteToolInput, project?: CreativeProject) {
    const assets = assetsFor(project);
    const { hydrated } = useAssetStore.getState();
    if (!hydrated) throw new Error("资产还在加载中，请稍后重试");
    const kind = input.kind === "text" || input.kind === "image" || input.kind === "video" || input.kind === "audio" ? input.kind : "all";
    const keyword = String(input.keyword || "").trim().toLowerCase();
    const ids = input.ids as string[] | undefined;
    const filtered = assets.filter((asset) => {
        if (ids && !ids.includes(asset.id)) return false;
        if (kind !== "all" && asset.kind !== kind) return false;
        if (!keyword) return true;
        return [asset.title, asset.note, asset.source].filter(Boolean).join(" ").toLowerCase().includes(keyword);
    });
    const { page, pageSize, start, end } = paginate(input, filtered.length, 20, input.includeContent ? 20 : 100);
    const items = filtered.slice(start, end).map((asset) => ({
        id: asset.id,
        kind: asset.kind,
        title: asset.title,
        source: asset.source,
        note: asset.note,
        createdAt: asset.createdAt,
        updatedAt: asset.updatedAt,
        ...(input.includeContent && asset.kind === "text" ? { content: asset.data.content } : {}),
        ...(input.includeContent && asset.kind === "image" ? { storageKey: asset.data.storageKey, width: asset.data.width, height: asset.data.height } : {}),
    }));
    return { total: filtered.length, page, pageSize, items };
}

async function addAsset(input: SiteToolInput, signal?: AbortSignal, project?: CreativeProject) {
    const folderId = project?.defaultFolder;
    signal?.throwIfAborted();
    const kind = input.kind;
    const title = String(input.title || "").trim();
    if (!title) throw new Error("请提供资产标题 title");
    const source = typeof input.source === "string" ? input.source : "Agent";
    const note = typeof input.note === "string" ? input.note : undefined;
    const store = useAssetStore.getState();
    if (kind === "text") {
        const content = String(input.content || "").trim();
        if (!content) throw new Error("kind=text 时需要提供 content 文本内容");
        const id = store.addAsset({ kind: "text", folderId, title, coverUrl: "", source, note, data: { content } });
        return { ok: true, id, kind: "text" };
    }
    if (kind === "image") {
        const image = input.imageFile instanceof File ? input.imageFile : String(input.imageUrl || "").trim();
        if (!image) throw new Error("kind=image 时需要提供 imageUrl（图片地址或 dataURL）");
        try {
            const id = await saveMediaAsset(image, "image", { title, source, note, folderId, verifyImage: image instanceof File }, signal);
            if (image instanceof File) await flushAssetWrites();
            signal?.throwIfAborted();
            if (project) await linkExisting(project, id);
            return { ok: true, id, kind: "image" };
        } catch (error) {
            signal?.throwIfAborted();
            throw new Error("图片未能添加。请确认图片链接可访问，并检查保存位置。");
        }
    }
    throw new Error("assets_add 仅支持 kind=text 或 kind=image");
}

function paginate(input: SiteToolInput, total: number, defaultSize: number, maxSize = 100) {
    const pageSize = Math.max(1, Math.min(maxSize, Math.floor(Number(input.pageSize)) || defaultSize));
    const maxPage = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(maxPage, Math.max(1, Math.floor(Number(input.page)) || 1));
    const start = (page - 1) * pageSize;
    return { page, pageSize, start, end: start + pageSize };
}
