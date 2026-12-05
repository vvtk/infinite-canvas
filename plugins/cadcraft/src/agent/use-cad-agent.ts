import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CanvasNodeContext, RunTextAgentInput } from "@infinite-canvas/plugin-sdk";
import { errorText } from "../editor/protocol";
import { attachCadSession, rejectPendingCadSession } from "./session";
import { generateDxf } from "./generate-dxf";
import { runCadTask, type CadFileSession } from "./task";
import { useCadHistory, type Turn } from "./use-cad-history";

type RefImage = NonNullable<RunTextAgentInput["references"]>[number];
type Reference = { id: string; name: string; image?: RefImage; preview?: string; text?: string };
type Upload = Reference & { image: { storageKey: string }; preview: string };

export function useCadAgent(ctx: CanvasNodeContext, options: {
    ready: boolean;
    loadError: string;
    canStart(): boolean;
    openSession(): CadFileSession;
}) {
    const { projectId, signal } = ctx.scope;
    const nodeId = ctx.node.id;
    const history = useCadHistory(ctx);
    const [pendingTurn, setPendingTurn] = useState<Turn | null>(null);
    const turns = history.active?.turns ?? [];
    const [model, setModel] = useState("");
    const [reasoningEffort, setReasoningEffort] = useState<RunTextAgentInput["reasoningEffort"]>();
    const [prompt, setPrompt] = useState("");
    const [status, setStatus] = useState("");
    const [liveText, setLiveText] = useState("");
    const [uploads, setUploads] = useState<Upload[]>([]);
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
    useEffect(() => {
        const close = () => rejectPendingCadSession(projectId, nodeId, new Error("CAD 编辑器已关闭"));
        signal.addEventListener("abort", close, { once: true });
        return () => signal.removeEventListener("abort", close);
    }, [nodeId, projectId, signal]);

    function releasePreview(url: string) {
        URL.revokeObjectURL(url);
        urls.current.delete(url);
    }

    async function start(text: string, delegated: boolean, caller: AbortSignal) {
        if (!options.ready) throw new Error("CADCraft 图纸尚未就绪");
        if (running.current || uploading || !options.canStart()) throw new Error("CADCraft 有正在执行的任务");
        if (!history.canWrite()) throw new Error("CAD 聊天记录暂时不可用");
        const controller = new AbortController();
        const active = AbortSignal.any([signal, caller, controller.signal]);
        active.throwIfAborted();
        running.current = controller;
        const entry: Turn = { id: crypto.randomUUID(), prompt: text, delegated };
        let accepted = delegated;
        if (delegated) setPendingTurn(entry);
        setLiveText("");
        setStatus(delegated ? "正在分析图纸" : "正在保存消息");
        try {
            if (!delegated) {
                if (uploads.length) entry.images = uploads.map(({ name, image }) => ({ name, storageKey: image.storageKey }));
                if (!await history.record(entry, "submit")) throw new Error("CAD 消息尚未保存");
                accepted = true;
                setPrompt("");
                setUploads([]);
                setReferenceError("");
                for (const upload of uploads) releasePreview(upload.preview);
                setStatus("正在分析图纸");
            }
            active.throwIfAborted();
            const session = options.openSession();
            const context = turns.flatMap((turn): NonNullable<RunTextAgentInput["history"]> => turn.result ? [
                { role: "user", content: turn.prompt },
                { role: "assistant", content: turn.result.summary },
            ] : []);
            const material = references.flatMap(ref => ref.text ? [{ title: ref.name, text: ref.text }] : []);
            const result = await runCadTask({
                prompt: material.length ? `参考文本：${JSON.stringify(material)}\n用户任务：${text}` : text,
                history: context,
                references: references.flatMap(ref => ref.image ? [ref.image] : []), model: model || undefined, reasoningEffort,
                onDelta: reply => { if (!active.aborted) setLiveText(reply); },
            }, {
                ...session,
                generateDxf,
                runAgent: input => {
                    if (!ctx.models.runTextAgent) throw new Error("请更新画布以使用 CAD Agent 工具调用。");
                    return ctx.models.runTextAgent(input);
                },
                onStatus: setStatus,
            }, active);
            if (!signal.aborted) {
                setPendingTurn(null);
                await history.record({ ...entry, result }, "finish");
            }
            return result;
        } catch (error) {
            if (accepted && !signal.aborted) {
                setPendingTurn(null);
                await history.record({ ...entry, error: active.aborted ? "任务已停止。" : errorText(error) }, "finish");
            }
            throw error;
        } finally {
            running.current = null;
            if (!signal.aborted) {
                setLiveText("");
                setStatus("");
            }
        }
    }

    const startRef = useRef(start);
    useLayoutEffect(() => { startRef.current = start; });
    const ready = options.ready && history.ready;
    useEffect(() => {
        if (ready) return attachCadSession(ctx, (text, caller) => startRef.current(text, true, caller));
    }, [nodeId, projectId, ready, signal]);

    async function addFiles(files: File[]) {
        if (!files.length || uploading || running.current) return;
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
        history, status, liveText, references, uploading, referenceError,
        images: ctx.images, signal,
        async selectChat(id: string | null) {
            if (running.current || !await history.select(id)) return false;
            setPrompt("");
            return true;
        },
        isRunning: () => Boolean(running.current),
        stop: () => running.current?.abort(new Error("用户停止了 CAD 任务")),
        submit() {
            const text = prompt.trim();
            if (!text || running.current || uploading || !ready || !history.canSend || !history.canWrite() || !options.canStart() || signal.aborted) return;
            void start(text, false, signal).catch(() => {});
        },
        addFiles,
        removeUpload(ref: Reference) {
            if (running.current) return;
            if (ref.preview) releasePreview(ref.preview);
            setUploads(list => list.filter(item => item.id !== ref.id));
        },
    };
}
export type CadAgent = ReturnType<typeof useCadAgent>;
