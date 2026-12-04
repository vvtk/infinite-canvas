import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
    Box, Camera, ChevronDown, Download, Focus, FolderOpen, Image, Layers, MousePointer2, Move, Orbit, PanelsTopLeft,
    RotateCcw, Save, ScanLine, Sun, X,
} from "lucide-react";
import { Viewer as PascalViewer } from "@pascal-app/viewer";
import { DropdownMenu } from "radix-ui";
import { ViewportScene, type Viewport } from "./viewport-scene";
import type { Axis, DisplayState, LoadedView, SavedView, ViewerAction } from "../session";
import { exportSketchUp, readModel } from "./parse-model";
import { isGlb, isModelFile, modelDownload, modelFormats, type ModelFormat } from "./model-format";
import { ExternalModelResourceError, type Tool } from "./viewport";
import { ShadowPanel } from "./shadow-panel";
import { defaultShadowTime } from "./shadow-time";

const defaults: DisplayState = { wireframe: false, materials: true, background: true, shadows: false, section: null };
const tools = [
    ["select", "选择", MousePointer2], ["orbit", "环绕", Orbit], ["pan", "平移", Move],
] as const;
const presets = [
    ["front", "前视图"], ["back", "后视图"], ["left", "左视图"], ["right", "右视图"], ["top", "顶视图"],
] as const;
const displays = [
    ["wireframe", "线框", Box], ["materials", "材质", Layers], ["background", "背景", Image], ["shadows", "阴影", Sun],
] as const;
const axes = [["z", "前后"], ["x", "左右"], ["y", "上下"]] as const;
type Source = Pick<SavedView, "slot" | "name"> & { original: Blob; pending: boolean; convertedGlb?: ArrayBuffer };
type Notice = { text: string; error?: boolean };

function RailButton({ label, active, children, onClick, expanded }: {
    label: string; active?: boolean; children: ReactNode; onClick(): void; expanded?: boolean;
}) {
    return <div className="rail-item">
        <button type="button" aria-label={label} aria-pressed={active} aria-expanded={expanded} onClick={onClick}>{children}</button>
        <span aria-hidden="true">{label}</span>
    </div>;
}

export function Viewer({ request, scope }: { request(action: ViewerAction, signal: AbortSignal): Promise<unknown>; scope: AbortSignal }) {
    const root = useRef<HTMLElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const downloadTrigger = useRef<HTMLButtonElement>(null);
    const viewport = useRef<Viewport | null>(null);
    const session = useRef<AbortSignal | null>(null);
    const [ready, setReady] = useState(false);
    const connect = useCallback((current: Viewport | null) => {
        viewport.current = current;
        setReady(Boolean(current));
    }, []);
    const onCameraChange = useCallback(() => setDirty(true), []);
    const onRenderError = useCallback((error: unknown) => {
        console.error("[sketchup-viewer] 渲染场景失败", error);
        viewport.current?.failCapture("3D 视窗渲染失败，无法截取当前视角");
        setNotice({ text: "3D 视窗渲染失败，请重新打开查看器", error: true });
    }, []);
    const busyLock = useRef(false);
    const [source, setSource] = useState<Source | null>(null);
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
    const [replacement, setReplacement] = useState<File | null>(null);
    const needsSave = Boolean(source && (dirty || !hasThumbnail));

    useEffect(() => {
        const viewer = root.current;
        if (viewer && !viewer.contains(viewer.ownerDocument.activeElement)) viewer.focus();
    }, [busy]);

    async function run(label: string, work: () => Promise<void>, message?: string) {
        if (busyLock.current) return false;
        busyLock.current = true;
        setBusy(label);
        setNotice(null);
        try {
            await work();
            if (message) setNotice({ text: message });
            return true;
        } catch (error) {
            if (!session.current?.aborted) setNotice({ text: error instanceof Error ? error.message : "操作失败，请重试", error: true });
            return false;
        } finally {
            busyLock.current = false;
            setBusy("");
        }
    }

    async function show(file: Blob, next: Pick<SavedView, "slot" | "name">, saved?: SavedView, savedThumbnail = false) {
        const current = viewport.current;
        if (!current) throw new Error("当前环境无法创建 3D 视窗，请检查 WebGL 支持");
        const signal = session.current!;
        const glb = await readModel(file, next.name, signal);
        try {
            await current.load(glb, signal);
        } catch (error) {
            signal.throwIfAborted();
            if (error instanceof ExternalModelResourceError) throw error;
            console.error("[sketchup-viewer] 加载场景失败", error);
            throw new Error("无法显示此模型的几何或贴图");
        }
        const presentation = saved?.display ?? defaults;
        current.setTool("orbit");
        if (saved) current.setCamera(saved.camera);
        else current.fit();
        current.setDisplay(presentation);
        setSource({ ...next, original: file, pending: !saved, convertedGlb: isGlb(next.name) ? undefined : glb });
        setHasThumbnail(savedThumbnail);
        setDisplay(presentation);
        setTool("orbit");
        setSectionOpen(false);
        setDirty(!saved);
    }

    useEffect(() => {
        if (!ready) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, scope]);
        session.current = signal;
        void run("正在读取已保存的模型…", async () => {
            const { view, file, hasThumbnail: savedThumbnail } = await request({ action: "load" }, signal) as LoadedView;
            if (!view) return;
            if (!file) throw new Error("节点的模型附件已丢失，请重新打开本地模型");
            await show(file, { name: view.name, slot: view.slot }, view, savedThumbnail);
        });
        return () => controller.abort();
    }, [ready, request, scope]);

    async function save() {
        const current = viewport.current;
        const signal = session.current;
        if (!source || !current || !signal) throw new Error("无法保存当前视角，请重试");
        signal.throwIfAborted();
        const { name, slot, original, pending } = source;
        const { image, camera } = await current.capture();
        await request({ action: "save", view: { name, slot, camera, display }, image, file: pending ? original : undefined }, signal);
        setSource({ ...source, pending: false });
        setHasThumbnail(true);
        setDirty(false);
    }

    async function download(format: ModelFormat) {
        const current = viewport.current;
        const signal = session.current;
        const document = root.current?.ownerDocument;
        if (!source || !current || !signal || !document) return;
        const target = modelDownload(source.name, format);
        await run(`正在导出 .${format}…`, async () => {
            let blob = source.original;
            if (!target.original) {
                if (format === "glb") {
                    if (!source.convertedGlb) throw new Error("未找到转换后的 GLB，请重新打开模型");
                    blob = new Blob([source.convertedGlb], { type: "model/gltf-binary" });
                } else {
                    const model = await current.prepareSketchUp(signal);
                    blob = new Blob([await exportSketchUp(model, signal)], { type: "application/octet-stream" });
                }
            }
            signal.throwIfAborted();
            const url = URL.createObjectURL(blob);
            try {
                const link = document.createElement("a");
                link.href = url;
                link.download = target.name;
                link.click();
            } finally {
                setTimeout(() => URL.revokeObjectURL(url), 0);
            }
        });
        if (!signal.aborted) downloadTrigger.current?.focus();
    }

    async function closeViewer() {
        if (busyLock.current || scope.aborted) return;
        if (needsSave && !await run("正在保存节点…", save)) return;
        if (!scope.aborted) await request({ action: "close" }, scope);
    }

    function openModel(file: File) {
        const slot = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
        void run("正在加载模型…", () => show(file, { slot, name: file.name }));
    }

    function chooseFile(file: File) {
        if (busyLock.current) return;
        if (!isModelFile(file.name)) {
            setNotice({ text: "请选择 .skp 或 .glb 文件", error: true });
            return;
        }
        if (!dirty) openModel(file);
        else {
            setReplacement(file);
            dialog.current!.showModal();
        }
    }

    function dismissReplacement() {
        dialog.current?.close();
        setReplacement(null);
    }

    function setPresentation(next: DisplayState) {
        viewport.current?.setDisplay(next);
        setDisplay(next);
        setDirty(true);
    }

    function chooseSection(axis: Axis) {
        setPresentation({ ...display, section: { axis, offset: display.section?.offset ?? 0.5, reversed: display.section?.reversed ?? false } });
    }

    function capture() {
        if (!source || !viewport.current) return;
        const current = viewport.current;
        void run("正在写入截图…", async () => {
            const { image } = await current.capture();
            const name = `${source.name.replace(/\.(skp|glb)$/i, "")} · 截图.png`;
            await request({ action: "capture", image, name }, session.current!);
        }, "截图已添加到画布并连线");
    }

    function fit(view?: typeof presets[number][0]) {
        viewport.current?.fit(view);
        setDirty(true);
    }

    return <main ref={root} tabIndex={-1} className="sketchup-viewer" onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented || downloadOpen) return;
        event.preventDefault();
        event.stopPropagation();
        if (dialog.current?.open) dismissReplacement();
        else void closeViewer();
    }}>
        <header>
            <div className="heading" title={source?.name}><Box aria-hidden />
                <div><strong>{source?.name ?? "SketchUp 查看器"}</strong>
                    {source && <small>{isGlb(source.name) ? "高保真 GLB" : "SketchUp 模型"} · {dirty ? "未保存" : "已保存到节点"}</small>}</div>
            </div>
            <div className="actions" role="group" aria-label="模型操作">
                <input type="file" accept=".skp,.glb,model/gltf-binary" ref={input} hidden onChange={event => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) chooseFile(file);
                }} />
                <button type="button" title="打开模型" aria-label="打开模型" disabled={!!busy || !ready} onClick={() => input.current?.click()}><FolderOpen /><span>打开模型</span></button>
                <DropdownMenu.Root open={downloadOpen} onOpenChange={setDownloadOpen} modal={false}>
                    <DropdownMenu.Trigger asChild>
                        <button ref={downloadTrigger} type="button" title="下载模型" aria-label="下载模型" disabled={!source || !!busy}>
                            <Download /><span>下载模型</span><ChevronDown className="download-arrow" />
                        </button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content className="model-download-menu" align="start" sideOffset={4} collisionPadding={8}>
                        {modelFormats.map(format => <DropdownMenu.Item key={format} onSelect={() => void download(format)}>
                            下载 .{format}
                        </DropdownMenu.Item>)}
                    </DropdownMenu.Content>
                </DropdownMenu.Root>
                <button type="button" title="适应模型" aria-label="适应模型" disabled={!source || !!busy} onClick={() => fit()}><Focus /><span>适应模型</span></button>
                <button type="button" title="保存到节点" aria-label="保存到节点" disabled={!needsSave || !!busy} onClick={() => void run("正在保存节点…", save, "模型与视角已保存到节点")}><Save /><span>保存到节点</span></button>
                <button type="button" title="截图到画布" aria-label="截图到画布" disabled={!source || !!busy} onClick={capture}><Camera /><span>截图到画布</span></button>
            </div>
            <button type="button" className="close" title="返回画布" aria-label="返回画布" disabled={!!busy} onClick={() => void closeViewer()}><X /></button>
        </header>
        <div className="stage" onDragOver={event => {
            if (!event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = busy ? "none" : "copy";
            if (!busy) setDragging(true);
        }} onDragLeave={event => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
        }} onDrop={event => {
            event.preventDefault();
            setDragging(false);
            const file = Array.from(event.dataTransfer.files).find(item => isModelFile(item.name)) ?? event.dataTransfer.files[0];
            if (file) chooseFile(file);
        }}>
            <div className="surface" inert={!!busy}>
                <PascalViewer selectionManager="custom" presentation={null} useBvh={false} daylight={false}
                    disablePostFx transparent onRenderError={onRenderError}>
                    <ViewportScene connect={connect} onCameraChange={onCameraChange} onSelection={setSelection} />
                </PascalViewer>
            </div>
            {!source && <div className="empty"><Box size={40} aria-hidden="true" />
                <button type="button" disabled={!!busy || !ready} onClick={() => input.current?.click()}>打开 .skp 或 .glb 文件</button>
                <span>也可以拖入本地模型</span>
                <small>高保真 GLB：在 SketchUp 中选择「导出 3D 模型 → GLTF Binary」</small>
            </div>}
            {source && <div className="floating-tools">
                <div className="rail" role="group" aria-label="3D 工具" inert={!!busy}>
                    {tools.map(([id, label, Icon]) => <RailButton key={id} label={label} active={tool === id} onClick={() => {
                        viewport.current?.setTool(id);
                        if (id !== "select") viewport.current?.clearSelection();
                        setTool(id);
                    }}><Icon /></RailButton>)}
                    {presets.map(([id, label]) => <RailButton key={id} label={label} onClick={() => fit(id)}>
                        <PanelsTopLeft className={`axis-${id}`} /><i className={`view-indicator view-${id}`} />
                    </RailButton>)}
                    <hr />
                    {displays.map(([id, label, Icon]) => <RailButton key={id} label={label} active={display[id]} onClick={() => setPresentation({ ...display, [id]: !display[id] })}><Icon /></RailButton>)}
                    <hr />
                    <RailButton label="剖切" active={display.section !== null} expanded={sectionOpen} onClick={() => {
                        if (!display.section && !sectionOpen) chooseSection("z");
                        setSectionOpen(!sectionOpen);
                    }}><ScanLine /></RailButton>
                </div>
                {sectionOpen && <div className="section-panel" role="group" aria-label="剖切设置" inert={!!busy}>
                    <strong>剖切方向</strong>
                    <div className="section-row">{axes.map(([axis, label]) => <button type="button" key={axis} aria-pressed={display.section?.axis === axis} onClick={() => chooseSection(axis)}>{label}</button>)}</div>
                    {display.section && <>
                        <label htmlFor="section-position">切面位置 <output>{Math.round(display.section.offset * 100)}%</output></label>
                        <input id="section-position" type="range" min="0" max="100" value={Math.round(display.section.offset * 100)} onChange={event => {
                            if (display.section) setPresentation({ ...display, section: { ...display.section, offset: event.target.valueAsNumber / 100 } });
                        }} />
                        <div className="section-row">
                            <button type="button" aria-pressed={display.section.reversed} onClick={() => {
                                if (display.section) setPresentation({ ...display, section: { ...display.section, reversed: !display.section.reversed } });
                            }}><RotateCcw />反向</button>
                            <button type="button" onClick={() => { setPresentation({ ...display, section: null }); setSectionOpen(false); }}>关闭剖切</button>
                        </div>
                    </>}
                </div>}
            </div>}
            {source && display.shadows && <ShadowPanel time={display.shadowTime ?? defaultShadowTime} busy={!!busy}
                onChange={shadowTime => setPresentation({ ...display, shadowTime })} />}
            {selection && <div className="selection" title={selection} role="status"><Box />{selection}</div>}
            {(busy || notice) && <div className={`notice${notice?.error ? " error" : ""}`} role={notice?.error ? "alert" : "status"}>{busy || notice?.text}</div>}
            {dragging && <div className="drop-layer"><FolderOpen />松开以打开模型</div>}
        </div>
        <dialog ref={dialog} aria-labelledby="unsaved-title" onCancel={event => {
            event.preventDefault();
            dismissReplacement();
        }}>
            <h2 id="unsaved-title">保存当前模型与视角？</h2>
            <p>打开新模型前，可先将当前模型和取景设置保存到节点。</p>
            <div className="dialog-actions">
                <button type="button" onClick={dismissReplacement}>继续查看</button>
                <button type="button" onClick={() => {
                    dismissReplacement();
                    if (replacement) openModel(replacement);
                }}>放弃修改</button>
                <button type="button" onClick={async () => {
                    dismissReplacement();
                    if (replacement && await run("正在保存节点…", save, "模型与视角已保存到节点")) openModel(replacement);
                }}>保存并继续</button>
            </div>
        </dialog>
    </main>;
}
