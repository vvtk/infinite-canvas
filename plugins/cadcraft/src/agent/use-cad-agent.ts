import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CanvasNodeContext, GenerateTextInput } from "@infinite-canvas/plugin-sdk";
import type { CadRequest } from "../editor/bridge";
import { errorText, type CadAction, type CadFormat } from "../editor/protocol";
import { attachCadSession, rejectPendingCadSession } from "./session";
import { runCadTask, type CadPlan } from "./task";
import { useCadHistory, type Turn } from "./use-cad-history";

type RefImage = NonNullable<GenerateTextInput["references"]>[number];
type Reference = { id: string; name: string; image?: RefImage; preview?: string; text?: string };

export function useCadAgent(ctx: CanvasNodeContext, options: {
    request: CadRequest | null;
    loadError: string;
    canStart(): boolean;
    save(signal: AbortSignal): Promise<void>;
    exportFile(format: CadFormat, signal: AbortSignal): Promise<void>;
    onDrawingChanged(): void;
}) {
    const { projectId, signal } = ctx.scope;
    const nodeId = ctx.node.id;
    const history = useCadHistory(ctx);
    const [pendingTurn, setPendingTurn] = useState<Turn | null>(null);
    const turns = history.active?.turns ?? [];
    const [model, setModel] = useState("");
    const [reasoningEffort, setReasoningEffort] = useState<GenerateTextInput["reasoningEffort"]>();
    const [prompt, setPrompt] = useState("");
    const [status, setStatus] = useState("");
    const [approval, setApproval] = useState<{ plan: CadPlan; settle(value: boolean): void } | null>(null);
    const [uploads, setUploads] = useState<Reference[]>([]);
    const [uploading, setUploading] = useState(false);
    const [referenceError, setReferenceError] = useState("");
    const running = useRef<AbortController | null>(null);
    const urls = useRef(new Set<string>());
    useSyncExternalStore(ctx.subscribe, ctx.getSnapshot);
    const references = ctx.getUpstream().flatMap((node): Reference[] => {
        const meta = node.metadata;
        if (!meta) return [];
        if (node.type === "image" || meta.mediaKind === "image") {
            const image = meta.storageKey ? { storageKey: meta.storageKey } : meta.content ? { url: meta.content } : undefined;
            return image ? [{ id: node.id, name: node.title, image }] : [];
        }
        return node.type === "text" && meta.content ? [{ id: node.id, name: node.title, text: meta.content }] : [];
    }).concat(uploads);
    const models = ctx.models.listModels({ capability: "text" });
    const selectedModel = model || ctx.models.defaultModel({ capability: "text" });

    useEffect(() => {
        const previewUrls = urls.current;
        return () => { for (const url of previewUrls) URL.revokeObjectURL(url); previewUrls.clear(); };
    }, []);
    useEffect(() => {
        const failure = options.loadError || (!history.ready && history.error);
        if (failure) rejectPendingCadSession(projectId, nodeId, new Error(failure));
    }, [nodeId, options.loadError, projectId, history.ready, history.error]);
    useEffect(() => () => rejectPendingCadSession(projectId, nodeId, new Error("CAD 编辑器已关闭")), [nodeId, projectId]);

    async function start(text: string, delegated: boolean, caller: AbortSignal) {
        const request = options.request;
        if (!request) throw new Error("CADCraft 图纸尚未就绪");
        if (running.current || uploading || !options.canStart()) throw new Error("CADCraft 有正在执行的任务");
        if (!history.canWrite()) throw new Error("CAD 聊天记录暂时不可用");
        const controller = new AbortController();
        const active = AbortSignal.any([signal, caller, controller.signal]);
        active.throwIfAborted();
        running.current = controller;
        const id = crypto.randomUUID();
        const entry: Turn = { id, prompt: text, delegated };
        setPendingTurn(entry);
        setStatus("正在分析图纸");
        try {
            const context = turns.flatMap(turn => turn.result ? [{ request: turn.prompt, result: turn.result }] : []);
            const material = references.flatMap(ref => ref.text ? [{ title: ref.name, text: ref.text }] : []);
            const result = await runCadTask({
                prompt: `${context.length ? `对话历史：${JSON.stringify(context)}\n` : ""}${material.length ? `参考文本：${JSON.stringify(material)}\n` : ""}用户任务：${text}`,
                references: references.flatMap(ref => ref.image ? [ref.image] : []), model: model || undefined, reasoningEffort,
            }, {
                request: async <T,>(action: CadAction, operationSignal: AbortSignal) => {
                    const value = await request<T>(action, operationSignal);
                    if (action.type === "execute") options.onDrawingChanged();
                    return value;
                },
                generate: input => ctx.models.generateText(input),
                confirm: (plan, active) => new Promise<boolean>((resolve, reject) => {
                    active.throwIfAborted();
                    setStatus("等待确认 CAD 操作");
                    const abort = () => reject(active.reason);
                    active.addEventListener("abort", abort, { once: true });
                    setApproval({ plan, settle(value) {
                        active.removeEventListener("abort", abort);
                        setApproval(null);
                        if (value) setStatus("正在执行 CAD 操作");
                        resolve(value);
                    } });
                }),
                save: options.save,
                exportFile: options.exportFile,
                onProgress: completed => setStatus(`已完成 ${completed} 项 CAD 操作`),
            }, active);
            if (!signal.aborted) {
                setPendingTurn(null);
                await history.record({ ...entry, result });
            }
            return result;
        } catch (error) {
            if (!signal.aborted) {
                setPendingTurn(null);
                await history.record({ ...entry, error: active.aborted ? "任务已停止" : errorText(error) });
            }
            throw error;
        } finally {
            running.current = null;
            if (!signal.aborted) {
                setApproval(null);
                setStatus("");
            }
        }
    }

    const startRef = useRef(start);
    useLayoutEffect(() => { startRef.current = start; });
    const ready = Boolean(options.request) && history.ready;
    useEffect(() => {
        if (ready) return attachCadSession(ctx, (text, caller) => startRef.current(text, true, caller));
    }, [nodeId, projectId, ready, signal]);

    async function addFiles(files: File[]) {
        if (!files.length || uploading) return;
        setUploading(true);
        setReferenceError("");
        try {
            for (const file of files) {
                if (!file.type.startsWith("image/")) throw new Error("请选择参考图片");
                const image = await ctx.images.store(file, signal, { thumbnail: true });
                if (signal.aborted || !image.storageKey) {
                    URL.revokeObjectURL(image.url);
                    if (!signal.aborted) throw new Error("参考图片未保存");
                    return;
                }
                urls.current.add(image.url);
                setUploads(list => [...list, { id: crypto.randomUUID(), name: file.name, image: { storageKey: image.storageKey }, preview: image.url }]);
            }
        } catch (error) { if (!signal.aborted) setReferenceError(errorText(error)); }
        finally { if (!signal.aborted) setUploading(false); }
    }

    return {
        models, model, selectedModel, setModel, reasoningEffort, setReasoningEffort, prompt, setPrompt,
        turns: pendingTurn ? [...turns, pendingTurn] : turns,
        history, approval, status, references, uploading, referenceError,
        async selectChat(id: string | null) {
            if (running.current || !await history.select(id)) return false;
            setPrompt("");
            return true;
        },
        isRunning: () => Boolean(running.current),
        stop: () => running.current?.abort(new Error("用户停止了 CAD 任务")),
        submit() {
            const text = prompt.trim();
            if (!text || running.current || uploading || !ready || !history.canWrite() || !options.canStart() || signal.aborted) return;
            setPrompt("");
            void start(text, false, signal).catch(() => {});
        },
        addFiles,
        removeUpload(ref: Reference) {
            if (ref.preview) { URL.revokeObjectURL(ref.preview); urls.current.delete(ref.preview); }
            setUploads(list => list.filter(item => item.id !== ref.id));
        },
    };
}
export type CadAgent = ReturnType<typeof useCadAgent>;
