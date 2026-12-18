import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
    Box, Camera, ChevronDown, Download, Focus, FolderOpen, Image, Layers, MousePointer2, Move, Orbit, PanelsTopLeft,
    Minimize2, PanelRightOpen, RotateCcw, Save, ScanLine, Sun, X,
} from "lucide-react";
import { Viewer as PascalViewer } from "@pascal-app/viewer";
import { DropdownMenu } from "radix-ui";
import type { AgentAttachment, CanvasInlinePanel, CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import type { SketchupAgent } from "../agent/use-sketchup-agent";
import { SketchupAgentPanel } from "../agent/panel";
import { createSectionPreview, type ViewerBridge } from "../agent/viewer-bridge";
import { ViewportScene, type Viewport } from "./viewport-scene";
import type { Axis, DisplayState, LoadedView, SavedView, ViewerAction } from "../session";
import { readModel } from "./parse-model";
import { isGlb, isModelFile, modelFileAccept, modelFormats, type ModelFormat } from "./model-format";
import type { Tool } from "./viewport";
import { ExternalModelResourceError } from "@infinite-canvas/plugin-sdk/local-model";
import { downloadModel } from "./download-model";
import { ShadowPanel } from "./shadow-panel";
import { defaultShadowTime } from "./shadow-time";

type Request = (action: ViewerAction, signal: AbortSignal) => Promise<unknown>;
const defaults: DisplayState = { wireframe: false, materials: true, background: true, shadows: false, section: null };
const tools = [["select", "选择", MousePointer2], ["orbit", "环绕", Orbit], ["pan", "平移", Move]] as const;
const presets = [["front", "前视图"], ["back", "后视图"], ["left", "左视图"], ["right", "右视图"], ["top", "顶视图"]] as const;
const displays = [["wireframe", "线框", Box], ["materials", "材质", Layers], ["background", "背景", Image], ["shadows", "阴影", Sun]] as const;
const axes = [["z", "前后"], ["x", "左右"], ["y", "上下"]] as const;
type Source = Pick<SavedView, "slot" | "name"> & { original: Blob; pending: boolean; convertedGlb?: ArrayBuffer };
type Notice = { text: string; error?: boolean };

function RailButton({ label, active, children, onClick, expanded }: { label: string; active?: boolean; children: ReactNode; onClick(): void; expanded?: boolean }) {
    return <div className="rail-item"><button type="button" aria-label={label} aria-pressed={active} aria-expanded={expanded} onClick={onClick}>{children}</button><span aria-hidden="true">{label}</span></div>;
}

export function Viewer({ ctx, request, scope, agent, bridgeRef, onReadyChange, initialized, onBusyChange, inline }: {
    ctx: CanvasNodeContext; request: Request; scope: AbortSignal; agent: SketchupAgent; bridgeRef: React.MutableRefObject<ViewerBridge | null>;
    onReadyChange(ready: boolean, error?: string): void;
    onBusyChange(busy: string): void;
    initialized: boolean;
    inline?: CanvasInlinePanel;
}) {
    const root = useRef<HTMLElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const downloadTrigger = useRef<HTMLButtonElement>(null);
    const agentPanel = useRef<HTMLElement>(null);
    const openAgent = useRef<HTMLButtonElement>(null);
    const viewport = useRef<Viewport | null>(null);
    const session = useRef<AbortSignal | null>(null);
    const [ready, setReady] = useState(false);
    const [agentOpen, setAgentOpen] = useState(true);
    useEffect(() => { if (inline?.agentRuns?.requested) setAgentOpen(true); }, [inline?.agentRuns?.requested?.key]);
    const [agentResizing, setAgentResizing] = useState(false);
    const [downloadOpen, setDownloadOpen] = useState(false);
    const [hasThumbnail, setHasThumbnail] = useState(false);
    const [busy, setBusy] = useState("");
    const [notice, setNotice] = useState<Notice | null>(null);
    const [dirty, setDirty] = useState(false);
    const [dragging, setDragging] = useState(false);
    const [selection, setSelection] = useState<string | null>(null);
    const [display, setDisplay] = useState(defaults);
    const [tool, setTool] = useState<Tool>("orbit");
    const [sectionOpen, setSectionOpen] = useState(false);
    const [sectionPreview] = useState(createSectionPreview);
    const [replacement, setReplacement] = useState<File | null>(null);
    const [source, setSource] = useState<Source | null>(null);
    const activeSource = useRef<Source | null>(null);
    const stagedArtifact = useRef<File | null>(null);
    const previousSource = useRef<Source | null>(null);
    const busyLock = useRef(false);
    const focusToggle = useRef(false);
    const needsSave = Boolean(source && (dirty || !hasThumbnail));

    const onSelection = useCallback((name: string | null) => setSelection(name), []);
    const connect = useCallback((current: Viewport | null) => { viewport.current = current; setReady(Boolean(current)); }, []);
    const onCameraChange = useCallback(() => setDirty(true), []);
    const onRenderError = useCallback((error: unknown) => {
        console.error("[sketchup-viewer] 渲染场景失败", error);
        viewport.current?.failCapture("3D 视窗渲染失败，无法截取当前视角");
        const message = "3D 视窗渲染失败，请结束编辑后重新打开查看器";
        setNotice({ text: message, error: true });
        onReadyChange(false, message);
    }, [onReadyChange]);

    useEffect(() => { if (inline?.visible) setAgentOpen(true); }, [inline?.visible]);
    useEffect(() => {
        const viewer = root.current;
        if (!inline && viewer && !viewer.contains(viewer.ownerDocument.activeElement)) viewer.focus();
    }, [busy, inline]);
    useEffect(() => { if (focusToggle.current) { focusToggle.current = false; (agentOpen ? agentPanel.current : openAgent.current)?.focus({ preventScroll: true }); } }, [agentOpen]);

    async function run(label: string, work: () => Promise<void>, message?: string) {
        if (busyLock.current) throw new Error("查看器正在执行其他操作");
        busyLock.current = true;
        setBusy(label);
        onBusyChange(label);
        setNotice(null);
        try { await work(); if (message) setNotice({ text: message }); }
        catch (error) { if (!session.current?.aborted) setNotice({ text: error instanceof Error ? error.message : "操作失败，请重试", error: true }); throw error; }
        finally { busyLock.current = false; if (!scope.aborted) { setBusy(""); onBusyChange(""); } }
    }

    async function show(file: Blob, next: Pick<SavedView, "slot" | "name">, saved?: SavedView, savedThumbnail = false, signal = session.current!, preset?: "top") {
        const current = viewport.current;
        if (!current) throw new Error("当前环境无法创建 3D 视窗，请检查 WebGL 支持");
        const glb = await readModel(file, next.name, signal);
        try { await current.load(glb, signal); }
        catch (error) {
            signal.throwIfAborted();
            if (error instanceof ExternalModelResourceError) throw error;
            console.error("[sketchup-viewer] 加载场景失败", error);
            throw new Error("无法显示此模型的几何或贴图");
        }
        sectionPreview.clear();
        const presentation = saved?.display ?? defaults;
        current.setTool("orbit");
        if (saved) current.setCamera(saved.camera); else current.fit(preset);
        current.setDisplay(presentation);
        previousSource.current = activeSource.current;
        activeSource.current = { name: next.name, slot: next.slot, original: file, pending: !saved && !savedThumbnail, convertedGlb: isGlb(next.name) ? undefined : glb };
        setSource(activeSource.current);
        setHasThumbnail(savedThumbnail);
        setDisplay(presentation);
        setTool("orbit");
        setSectionOpen(false);
        setDirty(!saved && !savedThumbnail);
        setSelection(null);
    }

    async function showNewFile(file: File, signal?: AbortSignal, preset?: "top") {
        if (!isModelFile(file.name)) throw new Error("请选择 .skp 或 .glb 文件");
        const slot = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
        await show(file, { slot, name: file.name }, undefined, false, signal, preset);
    }
    async function save(caller?: AbortSignal) {
        const current = viewport.current;
        const source = activeSource.current;
        const owner = session.current;
        const signal = caller && owner ? AbortSignal.any([caller, owner]) : owner;
        if (!source || !current || !signal) throw new Error("无法保存当前视角，请重试");
        signal.throwIfAborted();
        restoreSection();
        const display = current.getState().display;
        const { image, camera } = await current.capture();
        signal.throwIfAborted();
        await request({ action: "save", view: { name: source.name, slot: source.slot, camera, display }, image, file: source.pending ? source.original : undefined }, signal);
        activeSource.current = { ...source, pending: false };
        setSource(activeSource.current);
        setHasThumbnail(true);
        setDirty(false);
    }
    async function download(format: ModelFormat) {
        const current = viewport.current;
        const signal = session.current;
        const document = root.current?.ownerDocument;
        if (!source || !current || !signal || !document) return;
        await run(`正在导出 .${format}…`, async () => downloadModel(source.name, source.original, format, document, signal, { glb: source.convertedGlb, prepareSketchUp: () => current.prepareSketchUp(signal) }));
        if (!signal.aborted) downloadTrigger.current?.focus();
    }
    async function closeViewer() {
        if (inline && agent.isRunning()) { inline.minimize(); return; }
        if (busyLock.current || agent.status || scope.aborted) return;
        const source = activeSource.current;
        if (needsSave && !(source?.pending && source.original === stagedArtifact.current)) { try { await run("正在保存节点…", save, "模型与视角已保存到节点"); } catch { return; } }
        if (!scope.aborted) await request({ action: "close" }, scope);
    }
    function openModel(file: File) { void run("正在加载模型…", async () => { await showNewFile(file); onReadyChange(true); }).catch(() => {}); }
    function chooseFile(file: File) {
        if (busyLock.current || agent.isRunning()) return;
        if (!isModelFile(file.name)) { setNotice({ text: "请选择 .skp 或 .glb 文件", error: true }); return; }
        if (!dirty) openModel(file); else { setReplacement(file); dialog.current!.showModal(); }
    }
    function dismissReplacement() { dialog.current?.close(); setReplacement(null); }
    function setPresentation(next: DisplayState) { viewport.current?.setDisplay(next); setDisplay(next); setDirty(true); }
    function restoreSection(run?: AbortSignal) {
        const section = sectionPreview.restore(run);
        if (section !== undefined && viewport.current) setPresentation({ ...viewport.current.getState().display, section });
    }
    function chooseSection(axis: Axis) { setPresentation({ ...display, section: { axis, offset: display.section?.offset ?? 0.5, reversed: display.section?.reversed ?? false } }); }
    function capture() {
        if (!source || !viewport.current) return;
        const current = viewport.current;
        void run("正在写入截图…", async () => {
            const { image } = await current.capture();
            await request({ action: "capture", image, name: `${source.name.replace(/\.(skp|glb)$/i, "")} · 截图.png` }, session.current!);
        }, "截图已添加到画布并连线");
    }
    function fit(view?: typeof presets[number][0]) { viewport.current?.fit(view); setDirty(true); }

    useEffect(() => {
        if (!ready) { bridgeRef.current = null; return; }
        const getState = () => {
            const model = activeSource.current;
            return {
                model: model ? { name: model.name, mimeType: isGlb(model.name) ? "model/gltf-binary" : "application/octet-stream", pending: model.pending } : null,
                previousModelName: previousSource.current?.name ?? null,
                view: model ? viewport.current?.getState() ?? null : null,
            };
        };
        const currentModel = (signal: AbortSignal) => {
            const active = AbortSignal.any([signal, session.current!]);
            active.throwIfAborted();
            if (busyLock.current) throw new Error("查看器正在执行其他操作");
            const model = activeSource.current;
            const current = viewport.current;
            if (!model || !current) throw new Error("当前查看器未打开模型。");
            return { name: model.name, current, active };
        };
        const bridge: ViewerBridge = {
            async getView(signal) {
                signal.throwIfAborted();
                return getState();
            },
            async inspectCurrent(target, signal) {
                const { name, current } = currentModel(signal);
                return { name, ...current.inspectModel(target) };
            },
            async probeCurrent(segments, signal) {
                const { name, current, active } = currentModel(signal);
                return { name, ...current.probeModel(segments, active) };
            },
            async readGlb(source, signal) {
                const active = AbortSignal.any([signal, session.current!]);
                active.throwIfAborted();
                if (busyLock.current) throw new Error("查看器正在执行其他操作");
                const selected = source === "current" ? activeSource : previousSource;
                const model = selected.current;
                if (!model) throw new Error(source === "current" ? "请先打开或上传模型。" : "本次打开查看器后没有可取回的上一份模型。请重新导入原模型。");
                try {
                    const bytes = model.convertedGlb ?? await readModel(model.original, model.name, active);
                    active.throwIfAborted();
                    if (selected.current !== model) throw new Error("模型已切换，请重新选择来源。");
                    return { name: model.name, bytes };
                } catch (error) {
                    active.throwIfAborted();
                    throw new Error(`无法读取「${model.name}」：${error instanceof Error ? error.message : String(error)}`);
                }
            },
            async importModel(file, signal, preset, staged) {
                signal.throwIfAborted();
                if (busyLock.current) throw new Error("查看器正在执行其他操作");
                const active = AbortSignal.any([signal, session.current!]);
                await run("Agent 正在导入模型…", async () => {
                    await showNewFile(file, active, preset);
                    stagedArtifact.current = staged ? file : null;
                });
                signal.throwIfAborted();
                return getState();
            },
            async saveArtifact(file, signal) {
                signal.throwIfAborted();
                if (activeSource.current?.original !== file) throw new Error("当前查看器中的模型不是本任务的最终 GLB。");
                await run("正在保存到节点", () => save(signal), "模型与视角已保存到节点");
            },
            restoreSection,
            async setView(input, signal, runSignal) {
                signal.throwIfAborted();
                if (busyLock.current) throw new Error("查看器正在执行其他操作");
                if (input.preset === "fit") fit();
                else if (input.preset) fit(input.preset);
                if (input.tool) { viewport.current?.setTool(input.tool); if (input.tool !== "select") viewport.current?.clearSelection(); setTool(input.tool); }
                if (input.selection) { viewport.current?.setTool("select"); viewport.current?.selectObject(input.selection); setTool("select"); }
                const nextDisplay = { ...(viewport.current?.getState().display ?? defaults), ...Object.fromEntries(Object.entries(input.display ?? {}).filter(([, value]) => value !== undefined)) } as DisplayState;
                if (input.section !== undefined) {
                    nextDisplay.section = sectionPreview.change(nextDisplay.section, input.section, runSignal, input.keepSection);
                    if (!input.section) setSectionOpen(false);
                }
                if (input.display || input.section !== undefined) setPresentation(nextDisplay);
                signal.throwIfAborted();
                return getState();
            },
            async capture(signal) {
                signal.throwIfAborted();
                if (busyLock.current) throw new Error("查看器正在执行其他操作");
                await run("Agent 正在截取当前视图…", async () => {
                    const source = activeSource.current;
                    if (!source || !viewport.current) throw new Error("请先打开模型");
                    const { image } = await viewport.current.capture();
                    await request({ action: "capture", image, name: `${source.name.replace(/\.(skp|glb)$/i, "")} · Agent 截图.png` }, signal);
                }, "截图已添加到画布并连线");
            },
        };
        bridgeRef.current = bridge;
        return () => { if (bridgeRef.current === bridge) bridgeRef.current = null; };
    }, [ready, bridgeRef, request]);

    useEffect(() => {
        if (!ready) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, scope]);
        session.current = signal;
        void run("正在读取已保存的模型…", async () => {
            const { view, file, hasThumbnail: savedThumbnail, importFile } = await request({ action: "load" }, signal) as LoadedView;
            if (importFile) { try { await showNewFile(importFile); } catch (error) { signal.throwIfAborted(); if (view && file) await show(file, view, view, savedThumbnail); throw error; } return; }
            if (!view) return;
            if (!file) throw new Error("节点的模型附件已丢失，请重新打开本地模型");
            // 上传的模型已有附件，自动取景后保持干净，第一次编辑才保存新视角。
            await show(file, view, view.camera && view.display ? view : undefined, savedThumbnail || !view.camera);
        }).then(() => { if (!signal.aborted) onReadyChange(true); }, error => {
            if (!signal.aborted) onReadyChange(false, error instanceof Error ? error.message : "无法初始化 SketchUp 查看器");
        });
        return () => controller.abort();
    }, [ready, request, scope, onReadyChange]);

    const controlsLocked = Boolean(busy || agent.status || agent.isRunning());

    return <div className="sketchup-workspace" style={{ background: "var(--canvas-canvas-background, var(--background))", color: "var(--canvas-node-text, var(--foreground))" }}>
        <main ref={root} tabIndex={-1} className="sketchup-viewer" onKeyDown={event => {
            if (event.key !== "Escape" || event.defaultPrevented || downloadOpen) return;
            event.preventDefault(); event.stopPropagation();
            if (dialog.current?.open) dismissReplacement(); else if (inline) inline.minimize(); else void closeViewer();
        }}>
            <header>
                <div className="heading" title={source?.name}><Box aria-hidden /><div><strong>{source?.name ?? "SketchUp 查看器"}</strong>{source && <small>{isGlb(source.name) ? "高保真 GLB" : "SketchUp 模型"} · {dirty ? "未保存" : "已保存到节点"}</small>}</div></div>
                <div className="actions" role="group" aria-label="模型操作">
                    <input type="file" accept={modelFileAccept} ref={input} hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) chooseFile(file); }} />
                    <button type="button" title="打开模型" aria-label="打开模型" disabled={controlsLocked || !ready} onClick={() => input.current?.click()}><FolderOpen /><span>打开模型</span></button>
                    <DropdownMenu.Root open={downloadOpen} onOpenChange={setDownloadOpen} modal={false}><DropdownMenu.Trigger asChild><button ref={downloadTrigger} type="button" title="下载模型" aria-label="下载模型" disabled={!source || controlsLocked}><Download /><span>下载模型</span><ChevronDown className="download-arrow" /></button></DropdownMenu.Trigger><DropdownMenu.Content className="model-download-menu" align="start" sideOffset={4}>{modelFormats.map(format => <DropdownMenu.Item key={format} onSelect={() => void download(format)}>下载 .{format}</DropdownMenu.Item>)}</DropdownMenu.Content></DropdownMenu.Root>
                    <button type="button" title="适应模型" aria-label="适应模型" disabled={!source || controlsLocked} onClick={() => fit()}><Focus /><span>适应模型</span></button>
                    <button type="button" title="保存到节点" aria-label="保存到节点" disabled={!needsSave || controlsLocked} onClick={() => void run("正在保存节点…", save, "模型与视角已保存到节点").catch(() => {})}><Save /><span>保存到节点</span></button>
                    <button type="button" title="截图到画布" aria-label="截图到画布" disabled={!source || controlsLocked} onClick={capture}><Camera /><span>截图到画布</span></button>
                    {!agentOpen && <button ref={openAgent} type="button" className="agent-open" title="展开 SketchUp Agent" aria-label="展开 SketchUp Agent" onClick={() => { focusToggle.current = true; setAgentOpen(true); }}><PanelRightOpen /></button>}
                </div>
                {inline && <button type="button" className="close" title="返回画布" aria-label="返回画布" onClick={inline.minimize}><Minimize2 /><span>返回画布</span></button>}
                <button type="button" className="close" title={inline ? "结束编辑" : "返回画布"} aria-label={inline ? "结束编辑" : "返回画布"} disabled={!!busy} onClick={() => void closeViewer()}><X /></button>
            </header>
            <div className="stage" style={{ pointerEvents: agentResizing ? "none" : undefined }} onDragOver={event => { if (!event.dataTransfer.types.includes("Files")) return; event.preventDefault(); event.dataTransfer.dropEffect = controlsLocked ? "none" : "copy"; setDragging(true); }} onDragLeave={event => { if (event.currentTarget === event.target || !event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }} onDrop={event => { event.preventDefault(); setDragging(false); const file = event.dataTransfer.files[0]; if (file) chooseFile(file); }}>
                <div className="surface"><PascalViewer selectionManager="custom" presentation={null} useBvh={false} daylight={false} disablePostFx transparent onRenderError={onRenderError}><ViewportScene connect={connect} onCameraChange={onCameraChange} onSelection={onSelection} /></PascalViewer></div>
                {!source && <div className="empty"><Box size={40} aria-hidden="true" /><button type="button" disabled={controlsLocked || !ready} onClick={() => input.current?.click()}>打开 .skp 或 .glb 文件</button><span>也可以拖入本地模型</span><small>高保真 GLB：在 SketchUp 中选择「导出 3D 模型 → GLTF Binary」</small></div>}
                {source && <div className="floating-tools"><div className="rail" role="group" aria-label="3D 工具" inert={controlsLocked}>
                    {tools.map(([id, label, Icon]) => <RailButton key={id} label={label} active={tool === id} onClick={() => { viewport.current?.setTool(id); if (id !== "select") viewport.current?.clearSelection(); setTool(id); }}><Icon /></RailButton>)}
                    {presets.map(([id, label]) => <RailButton key={id} label={label} onClick={() => fit(id)}><PanelsTopLeft className={`axis-${id}`} /><i className={`view-indicator view-${id}`} /></RailButton>)}
                    <hr />{displays.map(([id, label, Icon]) => <RailButton key={id} label={label} active={display[id]} onClick={() => setPresentation({ ...display, [id]: !display[id] })}><Icon /></RailButton>)}
                    <hr /><RailButton label="剖切" active={display.section !== null} expanded={sectionOpen} onClick={() => { if (!display.section && !sectionOpen) chooseSection("z"); setSectionOpen(!sectionOpen); }}><ScanLine /></RailButton>
                </div>
                {sectionOpen && <div className="section-panel" role="group" aria-label="剖切设置" inert={controlsLocked}><strong>剖切方向</strong><div className="section-row">{axes.map(([axis, label]) => <button type="button" key={axis} aria-pressed={display.section?.axis === axis} onClick={() => chooseSection(axis)}>{label}</button>)}</div>{display.section && <><label htmlFor="section-position">切面位置 <output>{Math.round(display.section.offset * 100)}%</output></label><input id="section-position" type="range" min="0" max="100" value={Math.round(display.section.offset * 100)} onChange={event => { if (display.section) setPresentation({ ...display, section: { ...display.section, offset: event.target.valueAsNumber / 100 } }); }} /><div className="section-row"><button type="button" aria-pressed={display.section.reversed} onClick={() => { if (display.section) setPresentation({ ...display, section: { ...display.section, reversed: !display.section.reversed } }); }}><RotateCcw />反向</button><button type="button" onClick={() => { setPresentation({ ...display, section: null }); setSectionOpen(false); }}>关闭剖切</button></div></>}</div>}
                </div>}
                {source && display.shadows && <ShadowPanel time={display.shadowTime ?? defaultShadowTime} busy={controlsLocked} onChange={shadowTime => setPresentation({ ...display, shadowTime })} />}
                {selection && <div className="selection" title={selection} role="status"><Box />{selection}</div>}
                {(busy || notice) && <div className={`notice${notice?.error ? " error" : ""}`} role={notice?.error ? "alert" : "status"}>{busy || notice?.text}</div>}
                {dragging && <div className="drop-layer"><FolderOpen />松开以打开模型</div>}
            </div>
            <dialog ref={dialog} aria-labelledby="unsaved-title" onCancel={event => { event.preventDefault(); dismissReplacement(); }}><h2 id="unsaved-title">保存当前模型与视角？</h2><p>打开新模型前，可先将当前模型和取景设置保存到节点。</p><div className="dialog-actions"><button type="button" onClick={dismissReplacement}>继续查看</button><button type="button" onClick={() => { dismissReplacement(); if (replacement) openModel(replacement); }}>放弃修改</button><button type="button" onClick={async () => { dismissReplacement(); if (replacement) { try { await run("正在保存节点…", save); openModel(replacement); } catch { /* keep the current model */ } } }}>保存并继续</button></div></dialog>
        </main>
        <SketchupAgentPanel PromptInput={inline?.PromptInput} container={inline?.container} agent={agent} ready={initialized && !busy} theme={ctx.theme} open={agentOpen} panelRef={agentPanel} onClose={() => { focusToggle.current = true; setAgentOpen(false); }} onResizingChange={setAgentResizing} />
    </div>;
}
