import { Download, FilePlus, ImagePlus, LoaderCircle, PanelLeft, PanelRightOpen, Minimize2, Save, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { nodeProgress, type CanvasNodePanelProps } from "@infinite-canvas/plugin-sdk";
import { useNodeAgentStatus } from "@infinite-canvas/plugin-sdk/ui/node-agent-status";
import { NodeAgentPanel, useInlineAgentRun, useNodeAgentDelegation } from "@infinite-canvas/plugin-sdk/ui/node-agent-panel";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@infinite-canvas/plugin-sdk/ui/alert-dialog";
import { CadFrame, type EditorEvent } from "./cad-frame";
import { download } from "./download";
import { errorText, formatOf, mime, type CadFile, type CadFormat } from "./protocol";
import type { CadRequest } from "./bridge";
import { captureDrawing, readDrawing, savedCad, saveDrawing } from "../nodes/drawing";
import type { CadView } from "./view";
import { drawingFileAccept, takeDrawingImport } from "../nodes/import-drawing";
import { CadAgentPanel } from "../agent/panel";
import { readDxfText } from "../agent/dxf";
import type { CadCandidate, CadFileSession } from "../agent/task";
import { useCadAgent } from "../agent/use-cad-agent";

const formats = Object.keys(mime) as CadFormat[];
const downloadName = (name: string, format: CadFormat) => `${name.replace(/\.dxf$/i, "")}.${format}`;

export default function Editor({ ctx, onClose, inline }: CanvasNodePanelProps) {
    const signal = ctx.scope.signal;
    const nodeId = ctx.node.id;
    const [request, setRequest] = useState<CadRequest | null>(null);
    const [frameVersion, setFrameVersion] = useState(0);
    type Preview = { id: number; onEvent(event: EditorEvent, editor: CadRequest): void };
    const [preview, setPreview] = useState<Preview | null>(null);
    const [exportPreview, setExportPreview] = useState<Preview | null>(null);
    const frameId = useRef(0);
    const nextFrame = useRef(0);
    const revision = useRef(0);
    const [name, setName] = useState(savedCad(ctx.node)?.name ?? "未命名图纸.dxf");
    const [ready, setReady] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [error, setError] = useState("");
    const [notes, setNotes] = useState<string[]>([]);
    const [sidebars, setSidebars] = useState(false);
    const [agentOpen, setAgentOpen] = useState(true);
    const [agentResizing, setAgentResizing] = useState(false);
    const agentPanel = useRef<HTMLElement>(null);
    const openAgent = useRef<HTMLButtonElement>(null);
    const focusToggle = useRef(false);
    const [dirty, setDirty] = useState(false);
    const [busy, setBusy] = useState("");
    const currentAction = useRef(false);
    const originalDraft = useRef<CadFile | null>(null);
    const unsupportedSource = useRef<CadFile | null>(null);
    const [confirm, setConfirm] = useState<{ text: string; run(): void } | null>(null);
    const picker = useRef<HTMLInputElement>(null);

    const sidebarsRef = useRef(sidebars);
    useLayoutEffect(() => { sidebarsRef.current = sidebars; }, [sidebars]);

    useEffect(() => {
        if (!request) return;
        void request({ type: "sidebars", visible: sidebarsRef.current }, signal).catch(() => {});
        const applyTheme = () => {
            const theme = document.documentElement.classList.contains("dark") ? "dark" : "light";
            void request({ type: "theme", theme }, signal).catch(() => {});
        };
        const observer = new MutationObserver(applyTheme);
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
        applyTheme();
        return () => observer.disconnect();
    }, [request, signal]);

    // 排队期间上一轮可能替换预览 iframe，实际开始时读取最新的编辑器和图纸。
    const openCurrent = useRef<() => CadFileSession>(() => openFileSession(request!));
    useLayoutEffect(() => {
        openCurrent.current = () => {
            if (!request || !ready) throw new Error("CAD 图纸尚未就绪");
            return openFileSession(request);
        };
    });
    const agent = useCadAgent(ctx, {
        ready: ready && !!request,
        canStart: () => !currentAction.current && !confirm,
        openSession: () => openCurrent.current(),
        inline, uploadReferences: inline?.uploadReferences,
    });

    const queue = useInlineAgentRun({ inline, threadId: agent.history.selected, ready: ready && Boolean(request) && !busy && !confirm, error: loadError, send: agent.sendDraft, signal });
    useNodeAgentDelegation(inline?.delegation, ready && Boolean(request) && agent.history.ready,
        loadError || (!agent.history.ready ? agent.history.error : ""), agent.delegate);
    const loading = "正在加载 CAD 编辑器…";
    const agentStatus = agent.status || (queue.pending ? loading : "");
    const nodeRun = agent.history.activity;
    const nodeActivity = nodeRun ?? queue.loading;
    const latest = agent.history.threads[0];
    const lastTurn = latest?.turns.at(-1);
    const taskProgress = agent.taskProgress;
    const nodeTask = (nodeRun ?? (latest && agent.history.forThread(latest.id)))?.taskProgress;
    const step = nodeTask?.status === "running" ? nodeTask.steps[nodeTask.completed]?.title : undefined;
    const taskStatus = nodeTask ? `${nodeTask.retrySave ? "保存未完成，请重试保存" : nodeTask.status === "delivery" ? "等待交付" : "任务暂停"}${nodeTask.reason ? ` · ${nodeTask.reason}` : ""}` : "";
    const taskError = queue.failure || agent.history.error || loadError || lastTurn?.error;
    const status = nodeRun?.queued ? "排队中" : nodeRun?.status;
    const idle = nodeTask?.retrySave ? taskStatus || taskError : taskError || taskStatus;
    const message = nodeRun ? nodeProgress(status ?? "", nodeRun.liveTurn?.parts, step) : queue.loading ? loading : idle;
    useNodeAgentStatus(ctx, message || "", Boolean(nodeActivity), !nodeActivity && Boolean(taskError || nodeTask?.retrySave), nodeActivity);
    const stop = () => { queue.stop(); agent.stop(); };
    const panelAgent = { ...agent, status: agentStatus, stop,
        resumeGoal: inline && !agentStatus && !agent.history.saving && agent.history.canSend && !agent.uploading && !taskProgress?.retrySave
            ? () => queue.submit(agent.goalDraft(), inline.activate) : undefined,
    };
    const active = !inline || inline.active;
    const submitInline = () => {
        const draft = agent.snapshotDraft();
        if (draft && inline) queue.submit(draft, inline.activate);
    };
    useEffect(() => {
        if (inline?.visible) setAgentOpen(true);
    }, [inline?.visible, inline?.agentRuns?.requested?.key]);
    useLayoutEffect(() => {
        if (!focusToggle.current) return;
        focusToggle.current = false;
        (agentOpen ? agentPanel.current : openAgent.current)?.focus({ preventScroll: true });
    }, [agentOpen]);

    function openFileSession(editor: CadRequest): CadFileSession {
        let frame = frameId.current;
        let version = revision.current;
        let acceptedFile: CadFile | undefined;
        const checkCurrent = (active: AbortSignal) => {
            active.throwIfAborted();
            if (frameId.current !== frame || revision.current !== version) throw new Error("当前图纸已变化，请重新发起任务。");
        };
        return {
            assertCurrent: checkCurrent,
            async getView(active) {
                checkCurrent(active);
                const view = await editor<CadView>({ type: "get-view" }, active);
                checkCurrent(active);
                return view;
            },
            async setView(view, active) {
                checkCurrent(active);
                const result = await editor<CadView>({ type: "set-view", view }, active);
                checkCurrent(active);
                return result;
            },
            captureView: (name, active) => captureDrawing(ctx, editor, name, active, checkCurrent),
            async snapshot(active) {
                checkCurrent(active);
                const file = originalDraft.current ?? unsupportedSource.current ?? (dirty ? await fileFromEditor(editor, "dxf", name, active) : null);
                const drawing = await editor<Awaited<ReturnType<CadFileSession["snapshot"]>>["drawing"]>({
                    type: "inspect", entities: file !== null && file === unsupportedSource.current,
                }, active);
                checkCurrent(active);
                return { file, drawing };
            },
            async prepare(file, active) {
                checkCurrent(active);
                return previewFile(file, active, checkCurrent, (nextEditor) => {
                    editor = nextEditor;
                    frame = frameId.current;
                    version = revision.current;
                    acceptedFile = file;
                });
            },
            async renderPng(file, active) {
                const candidate = await previewFile(file, active, checkCurrent, () => {}, setExportPreview);
                try {
                    const png = await candidate.png(active);
                    checkCurrent(active);
                    return png;
                } finally {
                    candidate.dispose();
                }
            },
            downloadArtifact(blob, name, active) {
                checkCurrent(active);
                download(blob, name);
            },
            async deliverDraft(file, mode, active) {
                checkCurrent(active);
                if (acceptedFile !== file || originalDraft.current !== file) throw new Error("当前草稿已变化，请重新发起任务。");
                if (mode === "downloaded") download(new Blob([file.bytes], { type: mime.dxf }), file.name);
                if (mode === "saved") {
                    await saveDrawing(ctx, editor, file, active);
                    if (!active.aborted && frameId.current === frame && revision.current === version) setDirty(false);
                }
            },
        };
    }

    async function previewFile(file: CadFile, active: AbortSignal, checkCurrent: (signal: AbortSignal) => void, onPresent: (editor: CadRequest) => void, setFrame = setPreview): Promise<CadCandidate & { png(signal: AbortSignal): Promise<CadFile> }> {
        checkCurrent(active);
        const id = ++nextFrame.current;
        const dispose = () => setFrame(current => current?.id === id ? null : current);
        const previewWait = new AbortController();
        let editor: CadRequest;
        let loaded: CadCandidate["loaded"];
        try {
            editor = await new Promise<CadRequest>((resolve, reject) => {
                active.addEventListener("abort", () => reject(active.reason), { once: true, signal: previewWait.signal });
                setFrame({ id, onEvent(event, candidate) {
                    if (event.type === "ready") resolve(candidate);
                    if (event.type === "failed") reject(new Error(event.error));
                } });
            });
            checkCurrent(active);
            const { warnings } = await editor<{ warnings?: string[] }>({ type: "open", file }, active);
            if (warnings?.length) throw new Error(`CAD 试开报告问题：${warnings.join("；")}`);
            const { space, counts } = await editor<CadCandidate["loaded"]>({ type: "inspect", entities: false }, active);
            loaded = { space, counts };
            checkCurrent(active);
        } catch (error) {
            dispose();
            throw error;
        } finally {
            previewWait.abort();
        }
        function present(draft: boolean) {
            frameId.current = id;
            revision.current++;
            rememberSource(file);
            onPresent(editor);
            setRequest(() => editor);
            setFrameVersion(id);
            setName(file.name);
            setNotes([]);
            setDirty(draft);
            dispose();
        }
        return {
            dispose,
            loaded,
            png: active => fileFromEditor(editor, "png", file.name, active),
            present(active) {
                checkCurrent(active);
                present(true);
            },
            async deliver(mode, deliverySignal) {
                checkCurrent(deliverySignal);
                if (mode === "downloaded") {
                    download(new Blob([file.bytes], { type: mime.dxf }), file.name);
                    return;
                }
                if (mode === "saved") {
                    const sourceFrame = frameId.current;
                    const sourceRevision = revision.current;
                    await saveDrawing(ctx, editor, file, deliverySignal);
                    // 节点已经写入，取消时仍保留成功的交付回执。
                    if (deliverySignal.aborted || frameId.current !== sourceFrame || revision.current !== sourceRevision) return;
                }
                present(mode === "draft");
            },
        };
    }

    function toggleAgent(open: boolean) {
        focusToggle.current = true;
        setAgentOpen(open);
    }

    async function run(label: string, action: () => Promise<void>) {
        if (currentAction.current || agent.isRunning() || signal.aborted) return;
        currentAction.current = true;
        setBusy(label);
        setError("");
        setNotes([]);
        try { await action(); }
        catch (failure) { if (!signal.aborted) setError(errorText(failure)); }
        finally {
            currentAction.current = false;
            if (!signal.aborted) setBusy("");
        }
    }

    async function fileFromEditor(editor: CadRequest, format: CadFormat, baseName: string, active = signal): Promise<CadFile> {
        const result = await editor<{ bytes: ArrayBuffer; warnings?: string[] }>({ type: "file", format }, active);
        if (result.warnings?.length) setNotes(result.warnings);
        return { name: downloadName(baseName, format), bytes: result.bytes };
    }

    function rememberSource(file: CadFile | null) {
        originalDraft.current = file;
        unsupportedSource.current = file && readDxfText(file.bytes) === null ? file : null;
    }

    async function persist(editor: CadRequest, file: CadFile, active = signal) {
        await saveDrawing(ctx, editor, file, active);
        setName(file.name);
        rememberSource(file);
        setDirty(false);
    }

    async function storeFromEditor(editor: CadRequest, active = signal) {
        const original = originalDraft.current;
        if (original) return persist(editor, original, active);
        setDirty(true);
        const { bytes, warnings } = await editor<{ bytes: ArrayBuffer; warnings?: string[] }>({ type: "save-dxf", name: downloadName(name, "dxf") }, active);
        if (warnings?.length) setNotes(warnings);
        await persist(editor, { name, bytes }, active);
    }

    async function exportFile(editor: CadRequest, format: CadFormat, active = signal) {
        const file = (format === "dxf" ? originalDraft.current : null) ?? await fileFromEditor(editor, format, name, active);
        active.throwIfAborted();
        download(new Blob([file.bytes], { type: mime[format] }), file.name);
    }

    function editorEvent(id: number, event: EditorEvent, editor: CadRequest) {
        if (frameId.current !== id) return;
        switch (event.type) {
            case "failed":
                agent.invalidateTask();
                revision.current++;
                setReady(false);
                setLoadError(event.error);
                break;
            case "ready":
                setRequest(() => editor);
                void (async () => {
                    const file = await readDrawing(ctx, ctx.getNode(nodeId) ?? ctx.node, signal);
                    const result = file ? await editor<{ warnings?: string[] }>({ type: "open", file }, signal) : await editor({ type: "new" }, signal);
                    if (file) setNotes((result as { warnings?: string[] }).warnings ?? []);
                    signal.throwIfAborted();
                    if (frameId.current !== id) return;
                    rememberSource(file);
                    const picked = takeDrawingImport(ctx);
                    if (picked) importDrawing(editor, picked);
                    setReady(true);
                })().catch(failure => { if (!signal.aborted) setLoadError(errorText(failure)); });
                break;
            case "dirty":
                if (event.dirty) {
                    agent.invalidateTask();
                    revision.current++;
                    originalDraft.current = null;
                    setDirty(true);
                }
                break;
            case "save": {
                const format = formatOf(event.file.name);
                if (!ready || !format) return;
                if (format === "dxf") {
                    setDirty(true);
                    void run("正在保存图纸", () => persist(editor, originalDraft.current ?? event.file));
                } else {
                    download(new Blob([event.file.bytes], { type: mime[format] }), event.file.name);
                }
                break;
            }
        }
    }

    function importDrawing(editor: CadRequest, file: File) {
        void run("正在导入图纸", async () => {
            if (formatOf(file.name) !== "dxf") throw new Error("请选择 DXF 图纸");
            const drawing = { name: file.name, bytes: await file.arrayBuffer() };
            const result = await editor<{ warnings?: string[] }>({ type: "open", file: drawing }, signal);
            signal.throwIfAborted();
            setNotes(result.warnings ?? []);
            agent.invalidateTask();
            revision.current++;
            rememberSource(drawing);
            setName(file.name);
            setDirty(true);
        });
    }

    function close() {
        if (currentAction.current) return;
        if (queue.pending || agent.isRunning()) { inline?.minimize(); return; }
        const end = onClose;
        if (dirty) setConfirm({ text: "当前图纸还有修改未保存到节点。离开后会丢弃这些修改。", run: end });
        else end();
    }

    const activity = busy || agentStatus;
    const disabled = !ready || !!activity;
    return <>
        {inline?.target && <NodeAgentPanel ctx={ctx} inline={inline} agent={panelAgent} attachments={agent.attachments} remove={agent.removeAttachment}
            fileTypes={agent.fileTypes} running={Boolean(agentStatus)} canContinue={Boolean(agent.taskProgress)}
            canSend={Boolean(agent.selectedModel || taskProgress?.retrySave) && !busy && !confirm && agent.history.canSend && !agent.history.saving}
            retrySave={taskProgress?.retrySave ? submitInline : undefined} send={submitInline} stop={stop} />}
        {active && <div className="flex h-full min-h-0 flex-col" style={{ background: ctx.theme.canvas.background, color: ctx.theme.node.text }}
        onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented && !confirm) { event.preventDefault(); (inline?.minimize ?? close)(); } }}>
        <header className="cadcraft-editor-header" style={{ background: ctx.theme.node.panel, borderColor: ctx.theme.node.stroke }}>
            <span className="truncate text-sm" title={name}>{name}{dirty && " *"}</span>
            <div className="cadcraft-editor-actions flex flex-wrap items-center gap-1" role="group" aria-label="图纸操作">
                <Button variant="ghost" size="sm" disabled={disabled} onClick={() => picker.current?.click()}><FilePlus />导入 DXF</Button>
                <input ref={picker} type="file" accept={drawingFileAccept} className="hidden" onChange={event => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!file || !request) return;
                    if (dirty) setConfirm({ text: "继续导入会切换当前图纸，尚未保存到节点的修改不会进入新图纸。", run: () => importDrawing(request, file) });
                    else importDrawing(request, file);
                }} />
                <Button variant="ghost" size="sm" disabled={disabled} onClick={() => request && void run("正在保存图纸", () => storeFromEditor(request))}><Save />保存到节点</Button>
                <Button variant="ghost" size="sm" disabled={disabled} onClick={() => request && void run("正在写入图片节点", async () => {
                    await captureDrawing(ctx, request, name, signal);
                })}><ImagePlus />截图到画布</Button>
                <label className="flex items-center gap-2 px-2 text-sm"><Download size={16} aria-hidden />
                    <select aria-label="导出格式" value="" disabled={disabled} className="rounded bg-transparent p-1 text-inherit disabled:opacity-50" onChange={event => {
                        const format = event.target.value as CadFormat;
                        if (request && formats.includes(format)) void run("正在导出图纸", () => exportFile(request, format));
                    }}>
                        <option value="" disabled className="bg-popover text-popover-foreground">导出</option>
                        {formats.map(format => <option className="bg-popover text-popover-foreground" value={format} key={format}>{format.toUpperCase()}</option>)}
                    </select>
                </label>
                {!agentOpen && <Button ref={openAgent} variant="ghost" size="icon-sm" aria-label="展开 CAD 专属 Agent" title="展开 CAD 专属 Agent" onClick={() => toggleAgent(true)}><PanelRightOpen /></Button>}
                <Button variant="ghost" size="icon-sm" aria-label={sidebars ? "隐藏 CAD 侧边栏" : "显示 CAD 侧边栏"} aria-pressed={sidebars} disabled={disabled}
                    onClick={() => request && void run("正在更新布局", async () => { await request({ type: "sidebars", visible: !sidebars }, signal); setSidebars(!sidebars); })}><PanelLeft /></Button>
            </div>
            <div className="cadcraft-editor-close flex items-center gap-1">
                {inline && <Button variant="ghost" size="sm" onClick={inline.minimize}><Minimize2 />返回画布</Button>}
                <Button variant="ghost" size="icon-sm" aria-label={inline ? "结束编辑" : "返回画布"} title={inline ? "结束编辑" : "返回画布"} disabled={!!busy} onClick={close}><X /></Button>
            </div>
        </header>
        <div className="cadcraft-editor-body flex min-h-0 flex-1">
            <main className="relative min-w-0 flex-1 overflow-hidden" style={{ pointerEvents: agentResizing ? "none" : undefined }}>
                {Array.from(new Set([frameVersion, preview?.id, exportPreview?.id])).filter(id => id !== undefined).map(id => <CadFrame key={id} signal={signal}
                    hidden={id !== frameVersion} locked={id !== frameVersion || disabled || !!confirm}
                    onEvent={(event, editor) => {
                        if (id === exportPreview?.id) exportPreview.onEvent(event, editor);
                        else if (id === preview?.id && id !== frameId.current) preview.onEvent(event, editor);
                        else editorEvent(id, event, editor);
                    }} />)}
                {(!ready || loadError) && <div className="absolute inset-0 grid place-content-center justify-items-center gap-3 p-8 text-center" style={{ background: ctx.theme.canvas.background }}>
                    {loadError ? <>
                        <p role="alert">CAD 未能打开：{loadError}</p>
                        <Button variant="outline" onClick={() => { agent.invalidateTask(); setRequest(null); setLoadError(""); setSidebars(false); frameId.current = ++nextFrame.current; setFrameVersion(frameId.current); }}>重新加载</Button>
                    </> : <><LoaderCircle className="animate-spin" aria-hidden /><span role="status">正在加载 CAD…</span></>}
                </div>}
                {(busy || error || notes.length > 0) && <div className="absolute left-2 top-2 z-10 max-w-[calc(100%-1rem)] rounded-lg border px-3 py-2 text-xs"
                    style={{ background: ctx.theme.node.panel, borderColor: ctx.theme.node.stroke }}>
                    {busy && <p role="status" className="m-0">{busy}</p>}
                    {error && <p role="alert" className="m-0 text-destructive">{error}</p>}
                    {notes.length > 0 && <details className="max-h-[30dvh] overflow-auto"><summary>CAD 提示（{notes.length}）</summary><ul>{notes.map((note, index) => <li key={index}>{note}</li>)}</ul></details>}
                    {!busy && <Button variant="ghost" size="xs" onClick={() => { setError(""); setNotes([]); }}>关闭提示</Button>}
                </div>}
            </main>
            <CadAgentPanel PromptInput={inline?.PromptInput} container={inline?.container} agent={panelAgent} ready={!disabled && !confirm} theme={ctx.theme} open={agentOpen} panelRef={agentPanel} onClose={() => toggleAgent(false)} onResizingChange={setAgentResizing} />
        </div>
        <AlertDialog open={!!confirm} onOpenChange={open => { if (!open) setConfirm(null); }}>
            <AlertDialogContent container={inline?.container}><AlertDialogHeader><AlertDialogTitle>确认切换图纸</AlertDialogTitle><AlertDialogDescription>{confirm?.text}</AlertDialogDescription></AlertDialogHeader>
                <AlertDialogFooter><AlertDialogCancel>继续编辑</AlertDialogCancel><AlertDialogAction onClick={() => confirm?.run()}>继续</AlertDialogAction></AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    </div>}
    </>;
}
