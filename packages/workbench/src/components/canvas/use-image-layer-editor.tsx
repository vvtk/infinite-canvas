import { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import { nanoid } from "nanoid";
import { toast } from "sonner";
import { canvasApply, nodeGenerate, nodeStop } from "@infinite-canvas/plugin-sdk/builtin";
import { CanvasNodeType, type CanvasImageFile, type CanvasNodeData, type CanvasNodeImage } from "@infinite-canvas/shared/canvas/schema/canvas";
import { ModelExecutionError } from "@infinite-canvas/shared/model-http";
import { PluginError, getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { bindHostActions, hostActions } from "@workbench/lib/canvas/host-actions";
import { executeCommand } from "@workbench/lib/plugins/commands";
import { canvasBinding } from "@workbench/lib/plugins/runtime";
import { getImagePack, layerSplitPrompt } from "@workbench/lib/canvas/image-pack";
import { readNodeResource } from "@workbench/lib/canvas/node-registry";
import { prepareImage } from "@workbench/lib/canvas/canvas-session-media";
import { imageMetadata } from "@workbench/lib/canvas/canvas-node-factory";
import { fitNodeSize } from "@workbench/lib/canvas/canvas-node-size";
import { blobToDataUrl, readImageBlob } from "@workbench/services/image-storage";
import { requestGeneration } from "@workbench/services/api/image";
import { useConfigStore, modelCapabilityOf } from "@workbench/stores/use-config-store";
import { callScriptsReady } from "@workbench/stores/use-call-script-store";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import type { LayerEditorInput, LayerEditorSave, LayerEditorImage } from "./layer-editor";

const LayerEditor = lazy(() => import("./layer-editor").then(module => ({ default: module.CanvasLayerEditorDialog })));
type Record = { id: string; nodeId: string; slotId?: string; sourceNodeId?: string; sourceSlotId?: string; sourceKey?: string; sourceUrl?: string; controller: AbortController; input?: LayerEditorInput; preview?: { name: string; width: number; height: number; url: string }; error?: string; signature?: string; loadingFiles?: boolean; generating?: boolean };
const packSignature = (image: CanvasNodeImage) => JSON.stringify(image.pack?.images.map(file => [file.id, file.storageKey, file.content, file.status]));

export function useImageLayerEditor(session: CanvasSession) {
    const [editor, setEditor] = useState<Record | null>(null), current = useRef<Record | null>(null);
    const options = () => ({ session, scope: canvasBinding(session) });
    const update = (record: Record) => { if (current.current === record && !record.controller.signal.aborted) setEditor({ ...record }); };
    const close = (record: Record) => {
        if (current.current !== record) return;
        current.current = null; setEditor(null); record.controller.abort();
        if (record.preview) URL.revokeObjectURL(record.preview.url);
        if (record.generating && !session.signal.aborted) void executeCommand(nodeStop, { nodeId: record.nodeId }, options()).catch(() => {});
    };
    const slot = (record: Record) => {
        session.signal.throwIfAborted(); record.controller.signal.throwIfAborted();
        const node = session.getSnapshot().nodes.find(item => item.id === record.nodeId);
        if (!node) throw new PluginError("PLUGIN_NOT_FOUND");
        const image = node.metadata?.images?.find(item => item.id === (record.slotId ?? node.metadata?.primaryImageId)) ?? (!record.slotId ? node.metadata?.images?.[0] : undefined);
        return { node, image };
    };
    const load = async (record: Record) => {
        const { node, image } = slot(record), pack = image?.pack;
        if (record.generating && node.metadata?.status === "loading") return;
        if (!image || !pack || record.input || record.loadingFiles) return;
        if (pack.images.some(file => file.status === "error")) { record.error = "图片包未保存完整，请先重试或恢复原任务。"; update(record); return; }
        if (pack.images.some(file => file.status !== "success")) return;
        record.loadingFiles = true; record.slotId = image.id; record.signature = packSignature(image);
        try {
            const read = async (file: CanvasImageFile) => ({ id: file.id, source: await readImageBlob(file.storageKey, file.content, { signal: record.controller.signal }) });
            const [files, editorFiles] = await Promise.all([
                Promise.all(pack.images.map(async (file, index) => ({ ...await read(file), name: index ? `图层 ${index}` : "背景" }))),
                Promise.all((pack.editorFiles ?? []).map(read)),
            ]);
            slot(record);
            const svg = files.find(file => file.source.type === "image/svg+xml");
            record.input = {
                name: node.title || "生成图片包", width: image.naturalWidth, height: image.naturalHeight,
                files, editorFiles, svg: svg ? await svg.source.text() : undefined, state: pack.editor ? structuredClone(pack.editor) : undefined,
            };
            record.error = undefined; update(record);
        } catch (error) {
            if (!record.controller.signal.aborted) { record.error = error instanceof Error ? error.message : "图片包读取失败"; update(record); }
        } finally { record.loadingFiles = false; }
    };
    const splitModel = () => {
        const { config, isAiConfigReady, openConfigDialog } = useConfigStore.getState(), model = config.layerSplitModel;
        if (!model || modelCapabilityOf(config, model) !== "image" || !isAiConfigReady(config, model)) {
            openConfigDialog(true, { tab: "builtin:preferences", preferenceField: "layerSplitModel" }, model);
            toast.error("请先在生成偏好中选择可用的拆分模型", workbenchMessageOptions.error); return;
        }
        return model;
    };
    const generate = async (record: Record) => {
        if (record.generating) return;
        const model = splitModel(); if (!model) { close(record); return; }
        record.generating = true; record.error = undefined; update(record);
        try {
            await executeCommand(canvasApply, { ops: [{ type: "update_node", id: record.nodeId, metadata: { model } }] }, options());
            await executeCommand(nodeGenerate, { nodeId: record.nodeId, mode: "image", prompt: layerSplitPrompt }, options());
            if (!record.controller.signal.aborted) {
                await load(record);
                if (!record.input && !record.error) record.error = "模型未返回可编辑的图片包，请重试。";
            }
        } catch (error) {
            if (!record.controller.signal.aborted && !session.signal.aborted) {
                const metadata = session.getSnapshot().nodes.find(node => node.id === record.nodeId)?.metadata;
                record.error = metadata?.errorDetails || metadata?.images?.find(image => image.status === "error")?.errorDetails || record.error || (error instanceof ModelExecutionError ? error.message : getPluginErrorMessage(error));
            }
        } finally { record.generating = false; update(record); }
    };

    useLayoutEffect(() => {
        const dispose = bindHostActions(session, {
            nodeOpenLayersEditor: async ({ nodeId, slotId }, context) => {
                await callScriptsReady; context.signal.throwIfAborted();
                const node = session.getSnapshot().nodes.find(item => item.id === nodeId);
                if (!node) throw new PluginError("PLUGIN_NOT_FOUND");
                const active = current.current;
                if (active && !active.controller.signal.aborted && (active.nodeId === nodeId && active.slotId === slotId || active.sourceNodeId === nodeId && active.generating)) { update(active); return; }
                const pack = getImagePack(node, slotId);
                if (!pack && !splitModel()) return;
                if (current.current) close(current.current);
                const record: Record = { id: nanoid(), nodeId, slotId, controller: new AbortController() };
                current.current = record; update(record);
                if (pack) { await load(record); return; }
                try {
                    const resource = readNodeResource(node, "execute", context.scope, slotId);
                    if (resource?.kind !== "image") throw new PluginError("PLUGIN_NOT_FOUND");
                    record.sourceNodeId = nodeId; record.sourceSlotId = slotId; record.sourceKey = resource.storageKey; record.sourceUrl = resource.url;
                    const blob = await readImageBlob(resource.storageKey, resource.url, { signal: record.controller.signal });
                    const bitmap = await createImageBitmap(blob);
                    const original = { storageKey: resource.storageKey, url: resource.storageKey ? undefined : resource.url, width: bitmap.width, height: bitmap.height, bytes: blob.size, mimeType: blob.type };
                    bitmap.close();
                    context.signal.throwIfAborted(); record.controller.signal.throwIfAborted();
                    const latestSource = session.getSnapshot().nodes.find(item => item.id === nodeId);
                    const latestResource = latestSource && readNodeResource(latestSource, "render", context.scope, slotId);
                    if (!latestResource || latestResource.storageKey !== resource.storageKey || latestResource.url !== resource.url) throw new PluginError("PLUGIN_NOT_FOUND");
                    const model = splitModel(); if (!model) { close(record); return; }
                    record.preview = { name: node.title || "图片", width: original.width, height: original.height, url: URL.createObjectURL(blob) }; update(record);
                    const source: CanvasImageFile = { id: slotId ?? nodeId, status: "success", content: original.url ?? "", storageKey: original.storageKey, naturalWidth: original.width, naturalHeight: original.height, bytes: original.bytes, mimeType: original.mimeType };
                    const target: CanvasNodeData = { id: nanoid(), type: CanvasNodeType.Image, title: "生成图片包", position: { x: node.position.x + node.width + 96, y: node.position.y }, width: node.width, height: node.height,
                        metadata: { ...imageMetadata(original), layerSplitSource: source, prompt: layerSplitPrompt, composerContent: layerSplitPrompt, count: 1, size: `${original.width}x${original.height}`, keepMediaFrame: true, model } };
                    record.nodeId = target.id; record.slotId = undefined; record.sourceNodeId = nodeId;
                    await executeCommand(canvasApply, { ops: [{ type: "add_node", node: target }, { type: "connect_nodes", connection: { id: nanoid(), fromNodeId: nodeId, toNodeId: target.id } }], selection: { nodeIds: [target.id], connectionId: null } }, options());
                    await session.flush(); record.controller.signal.throwIfAborted();
                    void generate(record);
                } catch (error) {
                    if (!record.controller.signal.aborted) { record.error = error instanceof ModelExecutionError ? error.message : getPluginErrorMessage(error); update(record); }
                }
            },
        });
        const unsubscribe = session.subscribe(() => {
            const record = current.current; if (!record) return;
            try {
                const { node, image } = slot(record);
                if (record.sourceNodeId && !record.input) {
                    const source = session.getSnapshot().nodes.find(item => item.id === record.sourceNodeId);
                    const resource = source && readNodeResource(source, "render", canvasBinding(session), record.sourceSlotId);
                    if (!resource || resource.storageKey !== record.sourceKey || resource.url !== record.sourceUrl) { close(record); return; }
                }
                if (record.signature && (!image || record.signature !== packSignature(image))) { close(record); return; }
                if (image?.pack && !record.input && !record.error) void load(record);
                if (node.metadata?.errorDetails && !record.input) { record.error = node.metadata.errorDetails; update(record); }
            } catch { close(record); }
        });
        const abort = () => { if (current.current) close(current.current); };
        session.signal.addEventListener("abort", abort, { once: true });
        return () => { dispose(); unsubscribe(); session.signal.removeEventListener("abort", abort); abort(); };
    }, [session]);

    const save = async (record: Record, result: LayerEditorSave) => {
        const { image } = slot(record);
        if (!image?.pack || packSignature(image) !== record.signature) throw new Error("图片包内容已变化，请重新打开编辑器。");
        const editorFiles = await Promise.all((result.files ?? []).map(async file => {
            const previous = image.pack?.editorFiles?.find(item => item.id === file.id);
            if (previous) return previous;
            const saved = await prepareImage(file.source, record.controller.signal);
            return { id: file.id, ...imageMetadata(saved), content: saved.url ?? "", status: "success" as const, naturalWidth: saved.width, naturalHeight: saved.height, bytes: saved.bytes, mimeType: saved.mimeType };
        }));
        const cover = await prepareImage(result.composite, record.controller.signal);
        const { node, image: latest } = slot(record);
        if (!latest?.pack || packSignature(latest) !== record.signature) throw new Error("图片包内容已变化，请重新打开编辑器。");
        const fields = { ...imageMetadata(cover), content: cover.url ?? "" };
        const updated = { ...latest, ...fields, pack: { ...latest.pack, editor: result.document, editorFiles } };
        try {
            await executeCommand(canvasApply, { ops: [{ type: "update_node", id: node.id, metadata: {
                images: node.metadata!.images!.map(item => item.id === latest.id ? updated : item),
                ...((node.metadata?.primaryImageId ?? node.metadata?.images?.[0]?.id) === latest.id ? fields : {}),
            } }] }, options());
            await session.flush(); record.controller.signal.throwIfAborted();
        } catch (error) {
            if (!session.signal.aborted) session.updateDocument(document => ({ ...document, nodes: document.nodes.map(currentNode => {
                if (currentNode.id !== node.id) return currentNode;
                const currentSlot = currentNode.metadata?.images?.find(item => item.id === latest.id);
                if (currentSlot?.storageKey !== cover.storageKey || JSON.stringify(currentSlot.pack?.editor) !== JSON.stringify(result.document)) return currentNode;
                const primary = (currentNode.metadata?.primaryImageId ?? currentNode.metadata?.images?.[0]?.id) === latest.id;
                const { content, storageKey, naturalWidth, naturalHeight, bytes, mimeType } = latest;
                return { ...currentNode, metadata: { ...currentNode.metadata,
                    images: currentNode.metadata!.images!.map(item => item.id === latest.id ? latest : item),
                    ...(primary ? { content, storageKey, naturalWidth, naturalHeight, bytes, mimeType } : {}),
                } };
            }) }), { source: { kind: "ui" }, history: false });
            throw error;
        }
    };
    const importLayers = async (record: Record, images: LayerEditorImage[]) => {
        slot(record);
        const prepared = await Promise.all(images.map(async image => ({ name: image.name, image: await prepareImage(image.blob, record.controller.signal) })));
        const { node } = slot(record), snapshot = session.getSnapshot();
        const outputs = new Set(snapshot.connections.filter(edge => edge.fromNodeId === node.id).map(edge => edge.toNodeId));
        let y = snapshot.nodes.reduce((value, item) => outputs.has(item.id) ? Math.max(value, item.position.y + item.height + 32) : value, node.position.y);
        const nodes = prepared.map(item => {
            const size = fitNodeSize(item.image.width, item.image.height);
            const result: CanvasNodeData = { id: nanoid(), type: CanvasNodeType.Image, title: item.name, position: { x: node.position.x + node.width + 32, y }, ...size, metadata: imageMetadata(item.image) };
            y += result.height + 32; return result;
        });
        try {
            await executeCommand(canvasApply, { ops: [
                ...nodes.map(item => ({ type: "add_node" as const, node: item })),
                ...nodes.map(item => ({ type: "connect_nodes" as const, connection: { id: nanoid(), fromNodeId: node.id, toNodeId: item.id } })),
            ], selection: { nodeIds: nodes.map(item => item.id), connectionId: null } }, options());
            await session.flush(); record.controller.signal.throwIfAborted();
        } catch (error) {
            if (!session.signal.aborted) {
                const ids = new Set(nodes.map(item => item.id));
                session.updateDocument(document => ({ ...document, nodes: document.nodes.filter(item => !ids.has(item.id)), connections: document.connections.filter(edge => !ids.has(edge.toNodeId) && !ids.has(edge.fromNodeId)) }), { source: { kind: "ui" }, history: false });
            }
            throw error;
        }
    };
    const splitLayer = async (record: Record, image: LayerEditorImage, extraPrompt: string, requestSignal: AbortSignal): Promise<LayerEditorInput> => {
        slot(record);
        const model = splitModel();
        if (!model) throw new Error("请先在生成偏好中选择可用的拆分模型");
        const signal = AbortSignal.any([record.controller.signal, requestSignal]), bitmap = await createImageBitmap(image.blob);
        const width = bitmap.width, height = bitmap.height; bitmap.close();
        const config = { ...useConfigStore.getState().config, model, count: "1", size: `${width}x${height}` };
        const prompt = extraPrompt.trim() ? `${layerSplitPrompt}\n\n${extraPrompt.trim()}` : layerSplitPrompt;
        const results = await requestGeneration(config, prompt, { signal, savedSystemPrompt: "" }, [{ id: nanoid(), name: image.name, type: image.blob.type, dataUrl: await blobToDataUrl(image.blob) }]);
        signal.throwIfAborted(); slot(record);
        if (results.length < 2) throw new Error("模型未返回多个图层，请选择支持图层拆分的图像模型。");
        const files = await Promise.all(results.map(async (result, index) => ({ id: nanoid(), name: index ? `${image.name} · 图层 ${index}` : `${image.name} · 背景`, source: await readImageBlob(undefined, result.dataUrl, { signal }) })));
        signal.throwIfAborted(); slot(record);
        return { name: image.name, width, height, files };
    };
    if (!editor) return null;
    return <Suspense fallback={null}><LayerEditor key={editor.id} open input={editor.input} preview={editor.preview} loading={!editor.input && !editor.error} error={editor.error}
        onImport={images => { const record = current.current; if (!record || record.id !== editor.id) throw new Error("图层编辑器已关闭"); return importLayers(record, images); }}
        onSplit={(image, prompt, signal) => { const record = current.current; if (!record || record.id !== editor.id) throw new Error("图层编辑器已关闭"); return splitLayer(record, image, prompt, signal); }}
        onClose={() => { if (current.current?.id === editor.id) close(current.current); }}
        onRetry={() => { const record = current.current; if (!record) return; const node = session.getSnapshot().nodes.find(item => item.id === record.nodeId); if (!node) { close(record); return; } record.error = undefined; update(record); if (getImagePack(node, record.slotId)) void load(record); else if (node.metadata?.layerSplitSource) void generate(record); else { close(record); void hostActions.nodeOpenLayersEditor({ nodeId: node.id, slotId: record.slotId }); } }}
        onSave={result => { const record = current.current; if (!record || record.id !== editor.id) throw new Error("图层编辑器已关闭"); return save(record, result); }} /></Suspense>;
}
