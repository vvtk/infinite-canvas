import { buildImageSlotCopy } from "@workbench/components/canvas/nodes/image-transactions";
import type { HostActionMap } from "@workbench/lib/canvas/host-actions";
import { commitHostTransaction } from "@workbench/lib/canvas/host-transaction";
import type { Dispatch, SetStateAction } from "react";
import { nanoid } from "nanoid";
import type { CanvasSnapshot, CommandContext, ImageAngleParams } from "@infinite-canvas/plugin-sdk";
import { canvasFocusNode, nodeOpenPanel } from "@infinite-canvas/plugin-sdk/builtin";
import { getPluginErrorMessage, PluginError } from "@infinite-canvas/shared/plugins";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { CanvasNodeType, type CanvasNodeData, type CanvasWebImageWrite } from "@infinite-canvas/shared/canvas/schema/canvas";
import { NODE_DEFAULT_SIZE } from "@infinite-canvas/shared/canvas/schema/node-specs";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import { reserveWebImageWrite } from "@workbench/lib/canvas/web-image-writes";
import { prepareImage } from "@workbench/lib/canvas/canvas-session-media";
import { buildAngleLabel, buildAnglePrompt, buildGenerationConfig, isGenerationCanceled } from "@workbench/lib/canvas/canvas-generation-helpers";
import { buildImageGenerationMetadata, getCanvasNodeCreationSpec, imageMetadata } from "@workbench/lib/canvas/canvas-node-factory";
import { fitNodeSize, resizeMediaFrame } from "@workbench/lib/canvas/canvas-node-size";
import { readNodeResource } from "@workbench/lib/canvas/node-registry";
import { executeCommand } from "@workbench/lib/plugins/commands";
import { pluginRegistry } from "@workbench/lib/plugins/registry";
import { imageReferenceLabel } from "@workbench/lib/image-reference-prompt";
import { requestEdit } from "@workbench/services/api/image";
import { useConfigStore, type AiConfig } from "@workbench/stores/use-config-store";
import type { useCanvasTasks } from "../use-canvas-tasks";

type PreparedImage = Awaited<ReturnType<typeof prepareImage>>;
export type ApplyCanvasImageResult = (target: { nodeId: string; signal: AbortSignal; taskId?: string; write?: CanvasWebImageWrite }, url: string, update: (nodes: CanvasNodeData[], image: PreparedImage) => CanvasNodeData[], onAccepted: () => void) => Promise<boolean>;

type ImageEditGeneration = {
    session: CanvasSession;
    placeNodes: (nodes: CanvasNodeData[], openNodeId?: string) => CanvasNodeData[];
    getConfig: () => AiConfig;
    startGenerationRequest: (targetNodeId: string, originNodeId: string, runningId?: string, controller?: AbortController, parentSignal?: AbortSignal) => AbortController;
    finishGenerationRequest: (targetNodeId: string, controller: AbortController) => boolean;
    task: Pick<ReturnType<typeof useCanvasTasks>, "options">;
    applyImageResult: ApplyCanvasImageResult;
    setRunningNodeId: Dispatch<SetStateAction<string | null>>;
};

type AngleInput = { nodeId: string; slotId?: string; params: ImageAngleParams };
type MaskInput = HostActionMap["nodeEditImageMask"][0];

export function createImageEditCommands(generation: ImageEditGeneration) {
    const { session } = generation;
    const source = (nodeId: string, context: CommandContext, slotId?: string) => {
        context.signal.throwIfAborted();
        if (session.signal.aborted || context.canvas?.projectId !== session.projectId) throw new PluginError("PLUGIN_PROJECT_CHANGED");
        const node = context.canvas.getNodes().find((item) => item.id === nodeId);
        if (!node) throw new PluginError("PLUGIN_NOT_FOUND");
        const resource = readNodeResource(node, "execute", context.scope, slotId);
        if (resource?.kind !== "image" || !(resource.storageKey || resource.url)) throw new PluginError("PLUGIN_NOT_FOUND");
        resource.signal.throwIfAborted();
        return { node, resource };
    };
    const run = async (input: AngleInput | MaskInput, context: CommandContext): Promise<CanvasSnapshot> => {
        const { nodeId, slotId } = input;
        const mask = "maskDataUrl" in input ? input : undefined;
        mask?.editorSignal.throwIfAborted();
        const instructions = mask?.prompt.trim();
        const generate = mask ? mask.generate : true;
        const { node, resource } = source(nodeId, context, slotId);
        const slot = slotId === undefined ? undefined : node.metadata?.images?.find(image => image.id === slotId);
        const imageNode = slot ? { ...node, metadata: slot.generation ?? {} } : node;
        const config = { ...buildGenerationConfig(generation.getConfig(), imageNode, "image"), count: "1", ...(mask ? { size: imageNode.metadata?.size || "auto" } : {}) };
        if (generate && !useConfigStore.getState().isAiConfigReady(config, config.model)) {
            const settings = useConfigStore.getState();
            settings.openConfigDialog(true, "builtin:channels", config.model);
            throw new ModelExecutionError("MODEL_CONFIG_MISSING");
        }
        const metadata = slot ?? ((resource.storageKey ? resource.storageKey === node.metadata?.storageKey : resource.url === node.metadata?.content) ? node.metadata : undefined);
        // 连线引用节点的主图，给副图创建独立来源以便后续手动生成仍使用同一张图。
        const sourceCopy = mask && slotId !== undefined ? buildImageSlotCopy(node, slotId, nanoid()) : undefined;
        const anchor = sourceCopy ?? node;
        const references = [{ id: anchor.id, name: `${node.title || node.id}.png`, type: metadata?.mimeType || "image/png", dataUrl: resource.url, storageKey: resource.storageKey }];
        const prompt = mask ? [
            `参考${imageReferenceLabel(0)}为原图，${imageReferenceLabel(1)}是在原图上用蓝色半透明标注出的待修改区域。请只修改蓝色标注覆盖的区域，其余区域与原图保持完全一致，输出与原图相同尺寸的完整图片，并且结果中不要保留任何蓝色标注。`,
            mask.referenceFiles.length ? `${mask.referenceFiles.map((_, index) => imageReferenceLabel(index + 2)).join("、")}为补充参考图，仅用于指导蓝色标注区域的修改，不得改变选区之外的内容。` : "",
            instructions ? `修改要求：${instructions}` : "",
        ].filter(Boolean).join("\n\n") : buildAnglePrompt((input as AngleInput).params);
        const childId = nanoid();
        const imageId = nanoid();
        const write = generate ? reserveWebImageWrite(session, childId, "generate", imageId) : undefined;
        const size = mask ? { width: anchor.width, height: anchor.height } : NODE_DEFAULT_SIZE[CanvasNodeType.Image];
        const controller = new AbortController();
        const { signal } = controller;
        const parent = AbortSignal.any([context.signal, session.signal, resource.signal]);
        parent.throwIfAborted();
        const cancel = () => controller.abort(parent.reason);
        parent.addEventListener("abort", cancel, { once: true, signal });
        let created = false;
        let started = false;
        let canceled = false;
        let targetLost = false;
        let resultAccepted = false;
        const revision = session.getSnapshot().revision;
        const checkNodes = () => {
            if (signal.aborted) return;
            try {
                const current = source(nodeId, context, slotId);
                targetLost = created && session.getSnapshot().nodes.find((item) => item.id === childId)?.type !== CanvasNodeType.Image;
                if (targetLost || current.node.type !== node.type || current.resource.contributionId !== resource.contributionId || current.resource.storageKey !== resource.storageKey || current.resource.url !== resource.url) controller.abort(new PluginError("PLUGIN_NOT_FOUND"));
            } catch (error) { controller.abort(error); }
        };
        const unsubscribe = session.subscribe(checkNodes);
        const unsubscribeRegistry = pluginRegistry.subscribeAll(checkNodes);
        const unsubscribeHistory = session.on("document.committed", (event) => {
            if (event.revision <= revision) return;
            if (event.operation !== "transact" || event.removedNodeIds?.includes(childId)) targetLost = true;
            if (targetLost || event.removedNodeIds?.includes(nodeId)) controller.abort(new PluginError("PLUGIN_INACTIVE"));
        });
        try {
            let generationMetadata: ReturnType<typeof buildImageGenerationMetadata> | undefined;
            const nodes: CanvasNodeData[] = sourceCopy ? [sourceCopy] : [];
            if (mask) {
                const saveSignal = AbortSignal.any([signal, mask.editorSignal]);
                const image = await prepareImage(mask.maskDataUrl, saveSignal);
                const maskId = nanoid();
                const maskY = anchor.position.y + anchor.height + 96;
                nodes.push({ id: maskId, type: CanvasNodeType.Image, title: "遮罩标注", position: { x: anchor.position.x, y: maskY }, ...size, metadata: imageMetadata(image) });
                references.push({ id: maskId, name: "mask.png", type: image.mimeType, dataUrl: image.url, storageKey: image.storageKey });
                const referenceSpec = getCanvasNodeCreationSpec(CanvasNodeType.Image);
                let referenceY = maskY + size.height + 24;
                for (const file of mask.referenceFiles) {
                    const reference = await prepareImage(file, saveSignal);
                    const id = nanoid();
                    nodes.push({ ...referenceSpec, id, type: CanvasNodeType.Image, title: file.name, position: { x: anchor.position.x, y: referenceY }, metadata: { ...referenceSpec.metadata, ...imageMetadata(reference) } });
                    references.push({ id, name: file.name, type: reference.mimeType, dataUrl: reference.url, storageKey: reference.storageKey });
                    referenceY += referenceSpec.height + 24;
                }
                saveSignal.throwIfAborted();
            }
            checkNodes();
            signal.throwIfAborted();
            {
                generationMetadata = buildImageGenerationMetadata("edit", config, 1, references);
                const snapshot = { generationType: "edit" as const, prompt, model: config.model, size: config.size, quality: config.quality, background: config.background, systemPrompt: config.systemPrompt, references: generationMetadata.references || [] };
                nodes.push({ id: childId, type: CanvasNodeType.Image, title: mask ? instructions?.slice(0, 32) || "局部编辑结果" : buildAngleLabel((input as AngleInput).params), position: { x: anchor.position.x + anchor.width + 96, y: anchor.position.y }, width: size.width, height: size.height, metadata: { prompt, composerContent: prompt, status: generate ? "loading" : "idle", ...generationMetadata, ...(write && { webImageWrites: [write] }), images: [{ id: imageId, status: generate ? "loading" : "idle", content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "", generation: snapshot }] } });
                signal.throwIfAborted();
                if (generate) {
                    generation.startGenerationRequest(childId, node.id, childId, controller, context.signal);
                    started = true;
                    generation.setRunningNodeId(childId);
                }
                commitHostTransaction(context.canvas!, [
                    ...generation.placeNodes(nodes, childId).map((node) => ({ type: "add_node" as const, node })),
                    ...references.map((reference) => ({ type: "connect_nodes" as const, connection: { id: nanoid(), fromNodeId: reference.id, toNodeId: childId, ...(reference.id !== anchor.id ? { uploadedReference: true } : {}) } })),
                ], { selection: { nodeIds: [childId], connectionId: null } });
                created = true;
            }
            if (write) await session.flush();
            // 保存回执后关闭编辑器，已提交的生成请求由画布会话管理。
            mask?.onCommitted();
            checkNodes();
            signal.throwIfAborted();
            await executeCommand(nodeOpenPanel, { nodeId: childId }, { scope: context.scope, signal, session });
            if (mask) void executeCommand(canvasFocusNode, { nodeId: childId }, { scope: context.scope, signal, session }).catch(() => undefined);
            if (generate) {
                const options = generation.task.options(childId, node.id, signal, imageId);
                const image = (await requestEdit(config, prompt, references, options))[0];
                signal.throwIfAborted();
                const applied = await generation.applyImageResult({ nodeId: childId, signal, taskId: options.taskId, write }, image.dataUrl, (nodes, uploaded) => {
                    checkNodes();
                    signal.throwIfAborted();
                    const imageSize = fitNodeSize(uploaded.width, uploaded.height, size.width, size.height);
                    return nodes.map((item) => item.id === childId && item.type === CanvasNodeType.Image ? { ...item, ...resizeMediaFrame(item, imageSize), metadata: { ...item.metadata, ...imageMetadata(uploaded), prompt, ...generationMetadata, primaryImageId: imageId, images: item.metadata?.images?.map((slot) => slot.id === imageId ? { ...slot, content: uploaded.url || "", storageKey: uploaded.storageKey, naturalWidth: uploaded.width, naturalHeight: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType, status: "success" as const } : slot) } } : item);
                }, () => { resultAccepted = true; });
                if (!applied) throw new PluginError("PLUGIN_NOT_FOUND");
                signal.throwIfAborted();
            }
        } catch (error) {
            console.error("[canvas] image edit generation", mask ? "mask" : "angle", nodeId, childId, error);
            canceled = signal.aborted || isGenerationCanceled(error);
            if (generate && created && !resultAccepted && !canceled && !session.signal.aborted) {
                const errorDetails = error instanceof ModelExecutionError ? error.message : getPluginErrorMessage(error);
                session.updateDocument((document) => ({ ...document, nodes: document.nodes.map((item) => item.id === childId ? { ...item, metadata: { ...item.metadata, status: "error", errorDetails, webImageWrites: undefined, images: item.metadata?.images?.map((slot) => slot.id === imageId ? { ...slot, status: "error", errorDetails } : slot) } } : item) }), { source: { kind: "system", id: "generation" }, history: false });
            }
            throw error;
        } finally {
            unsubscribe();
            unsubscribeRegistry();
            unsubscribeHistory();
            parent.removeEventListener("abort", cancel);
            const current = started && generation.finishGenerationRequest(childId, controller);
            if (current) {
                generation.setRunningNodeId((value) => value === childId ? null : value);
                if (canceled && !targetLost && !session.signal.aborted) {
                    const pending = session.getSnapshot().nodes.find((item) => item.id === childId);
                    if (pending?.metadata?.status === "loading" && !pending.metadata.tasks?.length) session.updateDocument((document) => ({ ...document, nodes: document.nodes.map((item) => item.id === childId ? { ...item, metadata: { ...item.metadata, status: "idle", errorDetails: undefined, webImageWrites: undefined, images: item.metadata?.images?.map((slot) => slot.id === imageId && slot.status === "loading" ? { ...slot, status: "error", errorDetails: "生成已中断，请重试。" } : slot) } } : item) }), { source: { kind: "system", id: "generation" }, history: false });
                }
            }
        }
        return context.canvas!.getSnapshot();
    };
    return { nodeGenerateImageAngle: run, nodeEditImageMask: run };
}
