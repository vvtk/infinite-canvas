import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CanvasNodeContext, GenerateTextInput } from "@infinite-canvas/plugin-sdk";
import type { CadRequest } from "../editor/bridge";
import { errorText, type CadAction, type CadFormat } from "../editor/protocol";
import { attachCadSession, rejectPendingCadSession } from "./session";
import { runCadTask, type CadAgentResult, type CadPlan } from "./task";

type RefImage = NonNullable<GenerateTextInput["references"]>[number];
type Reference = { id: string; name: string; image?: RefImage; preview?: string; text?: string };
type Turn = { id: string; prompt: string; delegated: boolean; result?: CadAgentResult; error?: string };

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
    const [turns, setTurns] = useState<Turn[]>([]);
    const [model, setModel] = useState("");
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

    useEffect(() => {
        const previewUrls = urls.current;
        return () => { for (const url of previewUrls) URL.revokeObjectURL(url); previewUrls.clear(); };
    }, []);
    useEffect(() => {
        if (options.loadError) rejectPendingCadSession(projectId, nodeId, new Error(options.loadError));
    }, [nodeId, options.loadError, projectId]);
    useEffect(() => () => rejectPendingCadSession(projectId, nodeId, new Error("CAD 编辑器已关闭")), [nodeId, projectId]);

    async function start(text: string, delegated: boolean, caller: AbortSignal) {
        const request = options.request;
        if (!request) throw new Error("CADCraft 图纸尚未就绪");
        if (running.current || uploading || !options.canStart()) throw new Error("CADCraft 有正在执行的任务");
        const controller = new AbortController();
        const active = AbortSignal.any([signal, caller, controller.signal]);
        active.throwIfAborted();
        running.current = controller;
        const id = crypto.randomUUID();
        const entry: Turn = { id, prompt: text, delegated };
        setTurns(list => [...list, entry]);
        setStatus("正在分析图纸");
        try {
            const history = turns.flatMap(turn => turn.result ? [{ request: turn.prompt, result: turn.result }] : []);
            const material = references.flatMap(ref => ref.text ? [{ title: ref.name, text: ref.text }] : []);
            const result = await runCadTask({
                prompt: `${history.length ? `对话历史：${JSON.stringify(history)}\n` : ""}${material.length ? `参考文本：${JSON.stringify(material)}\n` : ""}用户任务：${text}`,
                references: references.flatMap(ref => ref.image ? [ref.image] : []), model: model || undefined,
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
            if (!signal.aborted) setTurns(list => list.map(turn => turn.id === id ? { ...turn, result } : turn));
            return result;
        } catch (error) {
            if (!signal.aborted) setTurns(list => list.map(turn => turn.id === id ? { ...turn, error: active.aborted ? "任务已停止" : errorText(error) } : turn));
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
    const ready = Boolean(options.request);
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
        models, model, setModel, prompt, setPrompt, turns, approval, status, references, uploading, referenceError,
        newChat() { if (!running.current) { setTurns([]); setPrompt(""); } },
        isRunning: () => Boolean(running.current),
        stop: () => running.current?.abort(new Error("用户停止了 CAD 任务")),
        submit() {
            const text = prompt.trim();
            if (!text || running.current || uploading || !ready || !options.canStart() || signal.aborted) return;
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
