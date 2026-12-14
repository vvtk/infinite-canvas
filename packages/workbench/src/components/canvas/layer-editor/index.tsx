import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ContextMenu, Dialog, DropdownMenu, Popover } from "radix-ui";
import { nanoid } from "nanoid";
import { ChevronDown, Copy, FileImage, Import, Scissors, Trash2 } from "lucide-react";
import { CanvasNodeCropDialog } from "../canvas-node-crop-dialog";
import { CanvasDialog } from "../canvas-dialog";
import { AlignCenterHorizontal, AlignCenterVertical, AlignLeft, AlignCenter, AlignRight, ArrowDown, ArrowUp, Download, Eye, EyeOff, FolderArchive, GripVertical, Hand, Info, Italic, Keyboard, Layers, LoaderCircle, LockKeyhole, Minus, MousePointer2, Plus, Redo2, RotateCcw, Save, Undo2, X } from "lucide-react";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { saveAs } from "file-saver";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { changeLayerText, clamp, exportLayerDocument, exportLayerImage, exportLayersPsd, exportLayersZip, hitLayer, layerKey, paintLayers, prepareLayerDocument, type Layer, type LayerAssets, type LayerDocument, type LayerEditorInput, type LayerEditorSave, type LayerEditorImage, type LayerFile, type LayerText } from "./document";
import styles from "./layer-editor.module.css";

export type { LayerDocument, LayerEditorInput, LayerEditorSave, LayerEditorImage } from "./document";
type Props = { open: boolean; input?: LayerEditorInput; preview?: { name: string; width: number; height: number; url: string }; loading?: boolean; error?: string; onRetry?: () => void; onClose: () => void; onSave: (result: LayerEditorSave) => Promise<void> | void; onImport?: (images: LayerEditorImage[]) => Promise<void>; onSplit?: (image: LayerEditorImage, prompt: string, signal: AbortSignal) => Promise<LayerEditorInput> };
type History = { document: LayerDocument; past: LayerDocument[]; future: LayerDocument[] };
type SplitTask = { id: string; layerId: string; controller: AbortController };
type Gesture = { kind: "move" | "resize" | "pan" | "property"; initial: LayerDocument; clientX: number; clientY: number; pan: { x: number; y: number }; layer?: Layer; corner?: string };
const shortcuts = [["移动工具", "V"], ["平移画面", "Space + 拖动"], ["微调位置", "← ↑ → ↓ · Shift ×10"], ["隐藏 / 显示图层", "H"], ["下移 / 上移", "[  ]"], ["重命名图层", "F2"], ["撤销", "Ctrl / ⌘ Z"], ["重做", "Ctrl / ⌘ Shift Z"], ["缩放 / 适应画面", "+  −  ·  0"], ["自由移动（不吸附）", "按住 Alt"], ["取消选择 / 关闭", "Esc"]];
const emptyDocument: LayerDocument = { width: 1, height: 1, layers: [] };
const copy = <T,>(value: T): T => structuredClone(value);
const identical = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function CanvasLayerEditorDialog(props: Props) {
    if (!props.open) return null;
    return <LayerEditor key={props.input?.name ?? "loading"} {...props} />;
}

function LayerEditor({ input, preview, loading, error, onRetry, onClose, onSave, onImport, onSplit }: Props) {
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const [history, setHistory] = useState<History>({ document: emptyDocument, past: [], future: [] });
    const historyRef = useRef(history); historyRef.current = history;
    const [ready, setReady] = useState(false), [message, setMessage] = useState("");
    const [selected, setSelected] = useState<string | null>(null), [renaming, setRenaming] = useState<string | null>(null);
    const [tool, setTool] = useState<"move" | "pan">("move"), [space, setSpace] = useState(false);
    const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
    const [frame, setFrame] = useState({ width: 800, height: 500 });
    const [keysOpen, setKeysOpen] = useState(false), [confirmClose, setConfirmClose] = useState(false), [busy, setBusy] = useState("");
    const [guides, setGuides] = useState<{ x?: number; y?: number }>({});
    const [inlineText, setInlineText] = useState<{ layerId: string; index: number; value: string } | null>(null);
    const [activeText, setActiveText] = useState(0);
    const [cropping, setCropping] = useState<{ layer: Layer; url: string } | null>(null);
    const [splitting, setSplitting] = useState<string | null>(null), [splitPrompt, setSplitPrompt] = useState("");
    const [splitTask, setSplitTask] = useState<SplitTask | null>(null);
    const splitTaskRef = useRef<SplitTask | null>(null), running = useRef(false), extraFiles = useRef(new Map<string, LayerFile>());
    const content = useRef<HTMLDivElement>(null), stage = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
    const opener = useRef<HTMLElement | null>(null), assets = useRef<LayerAssets>(new Map());
    const initial = useRef(emptyDocument), saved = useRef(emptyDocument), gesture = useRef<Gesture | null>(null);
    const lifetime = useRef<AbortController | null>(null), textOperation = useRef(0), listDrag = useRef<string | null>(null);
    const pendingText = useRef<Promise<boolean> | null>(null);
    const doc = history.document, layer = doc.layers.find(item => item.id === selected);
    const dirty = ready && !identical(doc, saved.current);
    const fit = Math.max(0.001, Math.min((frame.width - (frame.width < 640 ? 24 : 96)) / doc.width, (frame.height - 100) / doc.height));
    const scale = fit * view.zoom;
    const boardLeft = (frame.width - doc.width * scale) / 2 + view.x, boardTop = (frame.height - doc.height * scale) / 2 + view.y;
    const canEdit = ready && !busy;
    const canChangeAll = canEdit && !splitTask;
    const isSplitting = (id: string) => splitTaskRef.current?.layerId === id;
    const canEditLayer = (id: string) => canEdit && !isSplitting(id);
    const splitLayer = doc.layers.find(item => item.id === splitTask?.layerId);
    const bottomIndex = doc.layers[0]?.locked ? 1 : 0;
    const changeHistory = useCallback((next: History) => { historyRef.current = next; setHistory(next); }, []);
    const change = useCallback((next: LayerDocument, record = true) => {
        const current = historyRef.current;
        const locked = splitTaskRef.current?.layerId;
        if (locked && !identical(current.document.layers.find(item => item.id === locked), next.layers.find(item => item.id === locked))) return;
        if (identical(current.document, next)) return;
        changeHistory({ document: next, past: record ? [...current.past, current.document] : current.past, future: [] });
    }, [changeHistory]);
    const patchLayer = (id: string, patch: Partial<Layer>, record = !gesture.current) => {
        if (isSplitting(id)) return;
        const current = historyRef.current.document;
        change({ ...current, layers: current.layers.map(item => item.id === id ? { ...item, ...patch } : item) }, record);
    };
    const finishGesture = useCallback(() => {
        const current = gesture.current; gesture.current = null; setGuides({});
        if (!current || current.kind === "pan" || identical(current.initial, historyRef.current.document)) return;
        changeHistory({ ...historyRef.current, past: [...historyRef.current.past, current.initial], future: [] });
    }, [changeHistory]);
    const select = (id: string | null) => { setSelected(id); setInlineText(null); setActiveText(0); };

    useEffect(() => {
        const controller = new AbortController(); lifetime.current = controller;
        setReady(false); setMessage("");
        if (input) void prepareLayerDocument(input, controller.signal).then(result => {
            if (controller.signal.aborted) return;
            extraFiles.current = new Map(input.editorFiles?.map(file => [file.id, file]));
            assets.current = result.assets; initial.current = copy(result.original); saved.current = copy(result.document);
            changeHistory({ document: result.document, past: [], future: [] }); setReady(true);
        }).catch(reason => { if (!controller.signal.aborted) setMessage(reason instanceof Error ? reason.message : "图层无法加载"); });
        return () => { controller.abort(); splitTaskRef.current?.controller.abort(); splitTaskRef.current = null; textOperation.current++; assets.current.clear(); };
    }, [input, changeHistory]);

    useLayoutEffect(() => {
        if (!stage.current) return;
        const observer = new ResizeObserver(([entry]) => setFrame({ width: entry.contentRect.width, height: entry.contentRect.height }));
        observer.observe(stage.current); return () => observer.disconnect();
    }, [ready]);

    useLayoutEffect(() => {
        if (!ready || !canvas.current) return;
        try { paintLayers(canvas.current, doc, assets.current); }
        catch (reason) { setMessage(reason instanceof Error ? reason.message : "图层预览失败"); }
    }, [doc, ready]);

    useEffect(() => {
        const blur = () => { finishGesture(); setSpace(false); };
        window.addEventListener("blur", blur); window.addEventListener("pointerup", finishGesture); window.addEventListener("pointercancel", finishGesture);
        return () => { window.removeEventListener("blur", blur); window.removeEventListener("pointerup", finishGesture); window.removeEventListener("pointercancel", finishGesture); };
    }, [finishGesture]);

    const undo = () => {
        if (!canEdit || splitTaskRef.current) return;
        textOperation.current++;
        finishGesture(); const current = historyRef.current, previous = current.past.at(-1);
        if (previous) changeHistory({ document: previous, past: current.past.slice(0, -1), future: [...current.future, current.document] });
    };
    const redo = () => {
        if (!canEdit || splitTaskRef.current) return;
        textOperation.current++;
        finishGesture(); const current = historyRef.current, next = current.future.at(-1);
        if (next) changeHistory({ document: next, past: [...current.past, current.document], future: current.future.slice(0, -1) });
    };
    const arrangePosition = (id: string, position: number) => {
        const current = historyRef.current.document, index = current.layers.findIndex(item => item.id === id);
        if (index < 0 || current.layers[index].locked || isSplitting(id)) return index;
        const lockedIndex = current.layers.findIndex(item => isSplitting(item.id));
        const min = current.layers[0]?.locked ? 1 : 0;
        return clamp(position, lockedIndex >= 0 && index > lockedIndex ? lockedIndex + 1 : min, lockedIndex >= 0 && index < lockedIndex ? lockedIndex - 1 : current.layers.length - 1);
    };
    const arrange = (id: string, position: number) => {
        const current = historyRef.current.document, index = current.layers.findIndex(item => item.id === id), target = arrangePosition(id, position);
        if (index < 0 || target === index) return;
        const layers = [...current.layers], [item] = layers.splice(index, 1);
        layers.splice(target, 0, item); change({ ...current, layers });
    };
    const zoom = (factor: number, anchor?: { x: number; y: number }) => setView(current => {
        const next = clamp(current.zoom * factor, 0.25, 8), ratio = next / current.zoom;
        const x = anchor ? anchor.x - frame.width / 2 : 0, y = anchor ? anchor.y - frame.height / 2 : 0;
        return { zoom: next, x: x - (x - current.x) * ratio, y: y - (y - current.y) * ratio };
    });
    const requestClose = () => { if (busy) return; cancelSplitTask(); if (dirty || inlineText || pendingText.current) setConfirmClose(true); else onClose(); };
    const run = async (label: string, action: () => Promise<void>) => {
        if (running.current || !ready) return;
        running.current = true; finishGesture(); setBusy(label); setMessage("");
        try { if (pendingText.current && !await pendingText.current) throw new Error("文字修改未成功，请先检查输入内容"); await action(); }
        catch (reason) { if (!lifetime.current?.signal.aborted) setMessage(reason instanceof Error ? reason.message : "操作失败，请重试"); }
        finally { running.current = false; if (!lifetime.current?.signal.aborted) setBusy(""); }
    };
    const save = (close = false) => void run("正在保存", async () => {
        if (splitTaskRef.current) return;
        const current = copy(historyRef.current.document), result = await exportLayerDocument(current, assets.current);
        const used = new Set(current.layers.filter(item => !item.svg).map(item => item.sourceId));
        result.files = [...extraFiles.current.values()].filter(file => used.has(file.id));
        if (lifetime.current?.signal.aborted) return;
        await onSave(result); if (lifetime.current?.signal.aborted) return;
        saved.current = current; setConfirmClose(false); if (close) onClose();
    });
    useEffect(() => () => { if (cropping) URL.revokeObjectURL(cropping.url); }, [cropping]);
    const importLayers = (ids?: string[]) => void run("正在导入", async () => {
        if (splitTaskRef.current && (!ids || ids.some(isSplitting))) return;
        const current = copy(historyRef.current.document), layers = [...current.layers].reverse().filter(item => !ids || ids.includes(item.id));
        const images = await Promise.all(layers.map(item => exportLayerImage(item, assets.current, item.opacity, current)));
        await onImport?.(images); setMessage(`已导入 ${images.length} 个图层到画布`);
    });
    const duplicateLayer = (item: Layer) => {
        if (!canEditLayer(item.id)) return;
        finishGesture(); const current = historyRef.current.document, duplicate = { ...copy(item), id: nanoid(), name: `${item.name} 副本`, locked: false, kind: item.kind === "background" ? "image" as const : item.kind };
        const layers = [...current.layers]; layers.splice(layers.findIndex(value => value.id === item.id) + 1, 0, duplicate);
        change({ ...current, layers }); select(duplicate.id);
    };
    const cropLayer = (item: Layer) => void run("正在准备裁剪", async () => {
        if (isSplitting(item.id)) return;
        const image = await exportLayerImage(item, assets.current, 1);
        setCropping({ layer: copy(item), url: URL.createObjectURL(image.blob) });
    });
    const cancelSplitTask = () => {
        const task = splitTaskRef.current;
        splitTaskRef.current = null; setSplitTask(null); task?.controller.abort();
    };
    const confirmSplit = () => void run("正在准备拆分", async () => {
        const item = historyRef.current.document.layers.find(value => value.id === splitting);
        if (!item || !onSplit || !lifetime.current || splitTaskRef.current) return;
        const task: SplitTask = { id: nanoid(), layerId: item.id, controller: new AbortController() };
        splitTaskRef.current = task; setSplitTask(task); setSplitting(null);
        void performSplit(task, copy(item), splitPrompt);
    });
    const performSplit = async (task: SplitTask, item: Layer, prompt: string) => {
        const signal = AbortSignal.any([task.controller.signal, lifetime.current!.signal]);
        try {
            const image = await exportLayerImage(item, assets.current, 1);
            signal.throwIfAborted();
            const response = await onSplit!(image, prompt, signal);
            signal.throwIfAborted();
            const prepared = await prepareLayerDocument(response, signal);
            signal.throwIfAborted();
            if (prepared.document.layers.length < 2) throw new Error("模型未返回多个图层");
            if (pendingText.current) await pendingText.current;
            signal.throwIfAborted();
            if (splitTaskRef.current !== task) return;
            finishGesture();
            const sx = item.width * item.scale / response.width, sy = item.height * item.scale / response.height;
            const layers = prepared.document.layers.map((child, index): Layer => ({ ...child, id: nanoid(), x: item.x + child.x * sx, y: item.y + child.y * sy, width: child.width * sx, height: child.height * sy,
                visible: item.visible, opacity: child.opacity * item.opacity, locked: item.kind === "background" && index === 0,
                kind: item.kind === "background" && index === 0 ? "background" : child.kind === "background" ? "image" : child.kind }));
            for (const [key, bitmap] of prepared.assets) assets.current.set(key, bitmap);
            for (const file of response.files ?? []) extraFiles.current.set(file.id, file);
            const current = historyRef.current.document, index = current.layers.findIndex(value => value.id === item.id);
            if (index < 0) throw new Error("待拆分图层已不存在");
            const next = [...current.layers]; next.splice(index, 1, ...layers);
            splitTaskRef.current = null; setSplitTask(null);
            change({ ...current, layers: next }); setSelected(value => value === item.id ? layers.at(-1)!.id : value);
        } catch (error) { if (!signal.aborted && splitTaskRef.current === task) setMessage(error instanceof Error ? error.message : "图层拆分失败"); }
        finally { if (splitTaskRef.current === task) { splitTaskRef.current = null; setSplitTask(null); } }
    };
    const deleteLayer = (id: string) => {
        if (!canEditLayer(id)) return;
        finishGesture(); change({ ...historyRef.current.document, layers: historyRef.current.document.layers.filter(value => value.id !== id) }); select(null);
    };
    const layerMenu = (item: Layer | undefined, children: ReactNode) => <ContextMenu.Root><ContextMenu.Trigger asChild disabled={!canEdit || Boolean(inlineText)}>{children}</ContextMenu.Trigger><ContextMenu.Portal container={content.current}>
        {item && <ContextMenu.Content className="le-context-menu" onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
            <ContextMenu.Item disabled={!canEditLayer(item.id)} onSelect={() => duplicateLayer(item)}><Copy />复制图层</ContextMenu.Item>
            <ContextMenu.Item disabled={!canEditLayer(item.id) || !onImport} onSelect={() => importLayers([item.id])}><Import />导入画布</ContextMenu.Item>
            <ContextMenu.Item disabled={!canEditLayer(item.id) || !onSplit || Boolean(splitTask)} title={splitTask ? "已有图层正在拆分" : undefined} onSelect={() => { if (splitTaskRef.current) return; setMessage(""); setSplitPrompt(""); setSplitting(item.id); }}><Layers />拆分图层</ContextMenu.Item>
            <ContextMenu.Item disabled={!canEditLayer(item.id)} onSelect={() => cropLayer(item)}><Scissors />裁剪图层</ContextMenu.Item>
            <ContextMenu.Item disabled={!canEditLayer(item.id)} className="le-context-danger" onSelect={() => deleteLayer(item.id)}><Trash2 />删除图层</ContextMenu.Item>
            {splitTask && <div className="le-context-note">已有图层正在拆分</div>}
        </ContextMenu.Content>}
    </ContextMenu.Portal></ContextMenu.Root>;
    const editText = (id: string, index: number, patch: Partial<LayerText>) => {
        const signal = lifetime.current?.signal;
        if (!signal || busy || isSplitting(id)) return Promise.resolve(false);
        const operation = textOperation.current, previous = pendingText.current;
        const task = (async () => {
            try {
                await previous;
                if (signal.aborted || operation !== textOperation.current) return false;
                const current = historyRef.current.document.layers.find(item => item.id === id);
                if (!current) return false;
                const updated = await changeLayerText(current, index, patch, assets.current, signal);
                if (signal.aborted || operation !== textOperation.current) return false;
                const latest = historyRef.current.document.layers.find(item => item.id === id);
                if (!latest) return false;
                patchLayer(id, { ...updated, scale: latest.scale, opacity: latest.opacity, visible: latest.visible, name: latest.name,
                    x: latest.x + updated.x - current.x, y: latest.y + updated.y - current.y }); setMessage(""); return true;
            } catch (reason) { if (!signal.aborted) setMessage(reason instanceof Error ? reason.message : "文字修改失败"); return false; }
        })();
        pendingText.current = task;
        void task.finally(() => { if (pendingText.current === task) pendingText.current = null; });
        return task;
    };

    useEffect(() => {
        const keydown = (event: KeyboardEvent) => {
            if (!content.current || !content.current.contains(document.activeElement)) return;
            const target = event.target instanceof HTMLElement ? event.target : null;
            if (target?.closest("[role='menu']") || target?.matches("[aria-haspopup='menu']") && [" ", "ArrowDown", "ArrowUp"].includes(event.key)) return;
            const typing = target?.matches("input,textarea,select,[contenteditable='true']");
            if (event.key === "Escape") {
                event.preventDefault(); event.stopImmediatePropagation();
                if (confirmClose) setConfirmClose(false);
                else if (keysOpen) setKeysOpen(false);
                else if (inlineText) setInlineText(null);
                else if (typing) {
                    if (target instanceof HTMLInputElement && target.classList.contains("le-rename")) target.value = target.defaultValue;
                    setRenaming(null); content.current.focus();
                }
                else if (selected) select(null);
                else requestClose();
                return;
            }
            if (typing || !canEdit || confirmClose) return;
            if (event.key === " " && target?.getAttribute("role") === "switch") return;
            const key = event.key.toLowerCase(), mod = event.ctrlKey || event.metaKey;
            if (key === " " || key === "v" || key === "h" || key === "f2" || ["arrowleft", "arrowright", "arrowup", "arrowdown", "[", "]", "+", "=", "-", "0"].includes(key) || mod && (key === "z" || key === "y")) {
                event.preventDefault(); event.stopImmediatePropagation();
            } else return;
            if (key === " ") setSpace(true);
            else if (mod && (key === "z" || key === "y")) { if (event.shiftKey || key === "y") redo(); else undo(); }
            else if (key === "v") setTool("move");
            else if (key === "+" || key === "=") zoom(1.2);
            else if (key === "-") zoom(1 / 1.2);
            else if (key === "0") setView({ zoom: 1, x: 0, y: 0 });
            else if (layer && key === "h") patchLayer(layer.id, { visible: !layer.visible });
            else if (layer && !layer.locked && canEditLayer(layer.id)) {
                if (key === "f2") setRenaming(layer.id);
                else if (key === "[" || key === "]") arrange(layer.id, doc.layers.indexOf(layer) + (key === "]" ? 1 : -1));
                else { const step = event.shiftKey ? 10 : 1; if (key.startsWith("arrow")) patchLayer(layer.id, { x: layer.x + (key === "arrowright" ? step : key === "arrowleft" ? -step : 0), y: layer.y + (key === "arrowdown" ? step : key === "arrowup" ? -step : 0) }); }
            }
        };
        const keyup = (event: KeyboardEvent) => { if (event.code === "Space") setSpace(false); };
        window.addEventListener("keydown", keydown, true); window.addEventListener("keyup", keyup, true);
        return () => { window.removeEventListener("keydown", keydown, true); window.removeEventListener("keyup", keyup, true); };
    });

    useEffect(() => {
        const element = stage.current; if (!element) return;
        const wheel = (event: WheelEvent) => {
            event.preventDefault(); event.stopPropagation(); if (!ready || busy) return;
            const rect = element.getBoundingClientRect(); zoom(Math.pow(1.0015, -event.deltaY), { x: event.clientX - rect.left, y: event.clientY - rect.top });
        };
        element.addEventListener("wheel", wheel, { passive: false }); return () => element.removeEventListener("wheel", wheel);
    });

    const world = (event: { clientX: number; clientY: number }) => {
        const rect = stage.current!.getBoundingClientRect(); return { x: (event.clientX - rect.left - boardLeft) / scale, y: (event.clientY - rect.top - boardTop) / scale };
    };
    const pointerDown = (event: ReactPointerEvent, corner?: string) => {
        if (!canEdit || event.button !== 0 && event.button !== 1 || inlineText) return;
        event.preventDefault(); content.current?.focus({ preventScroll: true }); finishGesture();
        const position = world(event), inside = position.x >= 0 && position.y >= 0 && position.x <= doc.width && position.y <= doc.height;
        const hit = corner ? layer : hitLayer(doc, assets.current, position.x, position.y) ?? (inside ? doc.layers.find(item => item.kind === "background" && item.visible) : undefined);
        const pan = event.button === 1 || tool === "pan" || space;
        if (!pan && !corner) select(hit?.id ?? null);
        if (!pan && (!hit || hit.locked || isSplitting(hit.id))) return;
        stage.current?.setPointerCapture(event.pointerId);
        gesture.current = { kind: pan ? "pan" : corner ? "resize" : "move", initial: copy(doc), clientX: event.clientX, clientY: event.clientY, pan: { x: view.x, y: view.y }, layer: hit, corner };
    };
    const pointerMove = (event: ReactPointerEvent) => {
        const current = gesture.current; if (!current) return;
        const dx = (event.clientX - current.clientX) / scale, dy = (event.clientY - current.clientY) / scale, item = current.layer;
        if (current.kind === "pan") { setView(value => ({ ...value, x: current.pan.x + event.clientX - current.clientX, y: current.pan.y + event.clientY - current.clientY })); return; }
        if (!item) return;
        if (current.kind === "resize") {
            const corner = current.corner!, width = item.width * item.scale, height = item.height * item.scale;
            const ratio = Math.abs(dx) > Math.abs(dy) ? (width + (corner.includes("w") ? -dx : dx)) / width : (height + (corner.includes("n") ? -dy : dy)) / height;
            const next = clamp(item.scale * ratio, 0.1, 4);
            patchLayer(item.id, { scale: next, x: item.x + (corner.includes("w") ? item.width * (item.scale - next) : 0), y: item.y + (corner.includes("n") ? item.height * (item.scale - next) : 0) }, false); return;
        }
        if (current.kind !== "move") return;
        let x = item.x + dx, y = item.y + dy;
        const lockX = event.shiftKey && Math.abs(dx) <= Math.abs(dy), lockY = event.shiftKey && !lockX;
        if (lockX) x = item.x; if (lockY) y = item.y;
        const nextGuides: { x?: number; y?: number } = {};
        if (!event.altKey) {
            const xs = [0, doc.width / 2, doc.width], ys = [0, doc.height / 2, doc.height];
            for (const other of doc.layers) if (other.id !== item.id && other.visible && !other.locked) { xs.push(other.x, other.x + other.width * other.scale / 2, other.x + other.width * other.scale); ys.push(other.y, other.y + other.height * other.scale / 2, other.y + other.height * other.scale); }
            const snap = (position: number, size: number, targets: number[]) => {
                let delta = Infinity, guide: number | undefined;
                for (const target of targets) for (const offset of [0, size / 2, size]) if (Math.abs(target - position - offset) < Math.abs(delta)) { delta = target - position - offset; guide = target; }
                return Math.abs(delta) <= 6 / scale ? { position: position + delta, guide } : { position };
            };
            if (!lockX) { const next = snap(x, item.width * item.scale, xs); x = next.position; nextGuides.x = next.guide; }
            if (!lockY) { const next = snap(y, item.height * item.scale, ys); y = next.position; nextGuides.y = next.guide; }
        }
        setGuides(nextGuides); patchLayer(item.id, { x, y }, false);
    };

    const variables = { "--le-bg": theme.canvas.background, "--le-panel": theme.node.panel, "--le-text": theme.node.text, "--le-muted": theme.toolbar.item, "--le-faint": theme.node.faint, "--le-border": theme.toolbar.border, "--le-hover": theme.toolbar.itemHover, "--le-active": theme.toolbar.activeBg, "--le-accent": theme.node.activeStroke } as CSSProperties;
    const baseName = (input?.name || "图片").replace(/\.[^.]+$/, "");
    const status = error || message;
    return <Dialog.Root open onOpenChange={next => { if (!next) requestClose(); }}>
        <Dialog.Portal>
            <Dialog.Overlay className={styles.overlay} />
            <Dialog.Content ref={content} className={styles.root} style={variables} aria-describedby={undefined} data-canvas-shortcuts-ignore data-canvas-no-zoom
                onOpenAutoFocus={event => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; event.preventDefault(); content.current?.focus(); }}
                onCloseAutoFocus={event => { event.preventDefault(); opener.current?.isConnected && opener.current.focus({ preventScroll: true }); }}
                onEscapeKeyDown={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()}
                onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
                <header className="le-head"><div className="le-title"><Layers size={18} /><Dialog.Title>图层编辑器</Dialog.Title><span className="le-file">{input || preview ? <>{input?.name ?? preview?.name} · {ready ? doc.width : input?.width ?? preview?.width} × {ready ? doc.height : input?.height ?? preview?.height}</> : "正在准备图片包"}</span>{dirty && <span className="le-edited">已修改</span>}</div><div className="le-actions">
                    <Popover.Root open={keysOpen} onOpenChange={setKeysOpen}><Popover.Trigger asChild><IconButton label="快捷键" active={keysOpen}><Keyboard /></IconButton></Popover.Trigger><Popover.Portal><Popover.Content className={styles.keys} style={variables} side="bottom" align="end" sideOffset={8} onOpenAutoFocus={event => event.preventDefault()}>
                        <p>键盘快捷键</p>{shortcuts.map(([name, key]) => <div key={name}><span>{name}</span><kbd>{key}</kbd></div>)}
                    </Popover.Content></Popover.Portal></Popover.Root>
                    <IconButton label="关闭" disabled={Boolean(busy)} onClick={requestClose}><X /></IconButton>
                </div></header>
                <div className="le-body"><div className="le-canvas">
                    {layerMenu(layer, <div ref={stage} onContextMenu={event => { if (!canEdit) return; const point = world(event); const hit = hitLayer(doc, assets.current, point.x, point.y) ?? (point.x >= 0 && point.y >= 0 && point.x <= doc.width && point.y <= doc.height ? doc.layers.find(item => item.kind === "background" && item.visible) : undefined); select(hit?.id ?? null); }} className={`le-stage ${tool === "pan" || space ? "le-pan" : ""}`} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={finishGesture} onPointerCancel={finishGesture}
                        onDoubleClick={event => { if (!canEdit) return; const point = world(event), target = hitLayer(doc, assets.current, point.x, point.y); if (target?.texts.length && canEditLayer(target.id)) { const index = target.id === selected && activeText < target.texts.length ? activeText : 0; select(target.id); setActiveText(index); setInlineText({ layerId: target.id, index, value: target.texts[index].text }); } }}>
                        {ready && <div className="le-board" style={{ width: doc.width, height: doc.height, left: boardLeft, top: boardTop, transform: `scale(${scale})` }}>
                            <canvas ref={canvas} aria-label="图层合成画面" />
                            {guides.x !== undefined && <div className="le-guide le-guide-x" style={{ left: guides.x, width: 1 / scale }} />}{guides.y !== undefined && <div className="le-guide le-guide-y" style={{ top: guides.y, height: 1 / scale }} />}
                            {layer && layer.visible && <div className={`le-selection ${layer.kind === "background" ? "le-selection-background" : ""}`} style={{ left: layer.kind === "background" ? 0 : layer.x, top: layer.kind === "background" ? 0 : layer.y, width: layer.kind === "background" ? doc.width : layer.width * layer.scale, height: layer.kind === "background" ? doc.height : layer.height * layer.scale, borderWidth: 1 / scale }}>
                                <span className="le-selection-name" style={{ transform: `scale(${1 / scale})`, ...(layer.kind === "background" ? { left: 8 / scale, top: 8 / scale } : {}) }}>{layer.kind === "background" ? "背景" : layer.name}</span>
                                {layer.kind !== "background" && <span className="le-selection-size" style={{ transform: `translateX(-50%) scale(${1 / scale})` }}>{Math.round(layer.width * layer.scale)} × {Math.round(layer.height * layer.scale)}</span>}
                                {!layer.locked && !isSplitting(layer.id) && ["nw", "ne", "sw", "se"].map(corner => <button type="button" key={corner} aria-label={`${corner} 缩放图层`} className={`le-handle le-${corner}`} style={{ transform: `translate(-50%,-50%) scale(${1 / scale})` }} onPointerDown={event => { event.stopPropagation(); pointerDown(event, corner); }} />)}
                            </div>}
                        </div>}
                        {splitLayer && <div className="le-split-indicator" style={{ left: boardLeft + splitLayer.x * scale, top: boardTop + splitLayer.y * scale }} onPointerDown={event => event.stopPropagation()} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}>
                            <LoaderCircle className="le-spin" size={14} /><span role="status">正在拆分 · {splitLayer.name}</span><button type="button" aria-label={`取消拆分 ${splitLayer.name}`} onClick={event => { event.stopPropagation(); cancelSplitTask(); }}>取消</button>
                        </div>}
                        {inlineText && layer && <div className="le-inline" style={{ left: boardLeft + layer.x * scale, top: boardTop + layer.y * scale, width: Math.max(180, layer.width * layer.scale * scale), minHeight: Math.max(60, layer.height * layer.scale * scale) }} onPointerDown={event => event.stopPropagation()}>
                            <textarea autoFocus aria-label="画面内文字编辑" value={inlineText.value} onChange={event => setInlineText({ ...inlineText, value: event.target.value })} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); void editText(inlineText.layerId, inlineText.index, { text: inlineText.value }).then(success => { if (success) setInlineText(null); }); } }} />
                            <button type="button" onClick={() => void editText(inlineText.layerId, inlineText.index, { text: inlineText.value }).then(success => { if (success) setInlineText(null); })}>完成</button>
                        </div>}
                        {ready && !doc.layers.length && <div className="le-loading" role="status">暂无图层，可撤销或重置恢复</div>}
                        {!ready && preview && <img className="le-source-preview" src={preview.url} alt="原图片预览" />}
                        {!ready && <div className={`le-loading ${preview ? "le-loading-over-image" : ""}`} role="status">{status ? <><Info /><span>{status}</span>{onRetry && <button type="button" onClick={onRetry}>重试</button>}</> : <><LoaderCircle className="le-spin" /><span>{loading ? "正在拆分图层" : input ? "正在准备图层" : "暂无图层"}</span></>}</div>}
                    </div>)}
                    <div className="le-tools" onPointerDown={event => event.stopPropagation()}>
                        <IconButton label="移动工具 (V)" active={tool === "move"} disabled={!canEdit} onClick={() => setTool("move")}><MousePointer2 /></IconButton>
                        <IconButton label="平移画面 (Space)" active={tool === "pan"} disabled={!canEdit} onClick={() => setTool("pan")}><Hand /></IconButton><span className="le-divider" />
                        <IconButton label="缩小 (-)" disabled={!canEdit || view.zoom <= 0.25} onClick={() => zoom(1 / 1.2)}><Minus /></IconButton><button className="le-zoom" title="适应画面 (0)" disabled={!canEdit} onClick={() => setView({ zoom: 1, x: 0, y: 0 })}>{ready ? `${Math.round(scale * 100)}%` : "—"}</button><IconButton label="放大 (+)" disabled={!canEdit || view.zoom >= 8} onClick={() => zoom(1.2)}><Plus /></IconButton><span className="le-divider" />
                        <IconButton label="撤销" disabled={!canChangeAll || !history.past.length} onClick={undo}><Undo2 /></IconButton><IconButton label="重做" disabled={!canChangeAll || !history.future.length} onClick={redo}><Redo2 /></IconButton><span className="le-divider" />
                        <button disabled={!canChangeAll || identical(doc, initial.current)} onClick={() => { if (splitTaskRef.current) return; textOperation.current++; select(null); setMessage(""); change(copy(initial.current)); }}><RotateCcw size={14} /><span className="le-reset-label">重置</span></button>
                    </div>
                </div><aside className="le-panel" aria-label="图层控制面板"><div className="le-panel-head"><span>图层 <small>{doc.layers.length}</small></span><IconButton label="显示全部图层" disabled={!canEdit || doc.layers.every(item => item.visible || isSplitting(item.id))} onClick={() => change({ ...doc, layers: doc.layers.map(item => isSplitting(item.id) ? item : { ...item, visible: true }) })}><Eye /></IconButton></div><div className="le-scroll">
                    <div className="le-list">{[...doc.layers].reverse().map(item => <div key={item.id}>{layerMenu(item, <div onContextMenu={() => select(item.id)} className={`le-row ${item.id === selected ? "le-row-selected" : ""}`} aria-busy={isSplitting(item.id)} draggable={canEditLayer(item.id) && !item.locked && renaming !== item.id}
                        onDragStart={event => { listDrag.current = item.id; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", item.id); }} onDragOver={event => { if (!item.locked && !isSplitting(item.id)) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; } }} onDrop={event => { event.preventDefault(); const id = listDrag.current; listDrag.current = null; if (id && !isSplitting(item.id)) arrange(id, doc.layers.indexOf(item)); }} onDragEnd={() => { listDrag.current = null; }}>
                        <span className="le-grip">{isSplitting(item.id) ? <LoaderCircle className="le-spin" size={12} /> : item.locked ? <LockKeyhole size={12} /> : <GripVertical size={13} />}</span>
                        <button className="le-layer-select" type="button" disabled={!canEdit} aria-label={`选择图层 ${item.name}`} aria-pressed={item.id === selected} onClick={() => select(item.id)}><LayerThumbnail layer={item} assets={assets.current} /><span className="le-layer-label"><span onDoubleClick={event => { event.stopPropagation(); if (canEditLayer(item.id)) setRenaming(item.id); }}>{item.name}</span><small>{isSplitting(item.id) ? <span role="status">正在拆分</span> : <>{item.kind === "background" ? "背景" : item.texts.length ? "文字" : item.kind === "shape" ? "图形" : "图片"} · {Math.round(item.width)}×{Math.round(item.height)}</>}</small></span></button>
                        {renaming === item.id && !isSplitting(item.id) && <input className="le-rename" aria-label="图层名称" autoFocus defaultValue={item.name} onBlur={event => { const value = event.currentTarget.value.trim(); if (value) patchLayer(item.id, { name: value }); setRenaming(null); content.current?.focus({ preventScroll: true }); }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") { event.currentTarget.value = item.name; setRenaming(null); } }} />}
                        {isSplitting(item.id) && <IconButton label={`取消拆分 ${item.name}`} onClick={cancelSplitTask}><X /></IconButton>}
                        <IconButton label={`${item.visible ? "隐藏" : "显示"}图层 ${item.name}`} disabled={!canEditLayer(item.id)} onClick={() => patchLayer(item.id, { visible: !item.visible })}>{item.visible ? <Eye /> : <EyeOff />}</IconButton>
                    </div>)}</div>)}</div>
                    <div className="le-properties">{layer ? <><div className="le-properties-title"><button title="重命名图层 (F2)" disabled={!canEditLayer(layer.id)} onClick={() => setRenaming(layer.id)}>{layer.kind === "background" ? "背景" : layer.name}</button><small>{layer.kind === "background" ? "背景" : layer.texts.length ? "文字" : "对象"}</small></div>
                        {layer.kind === "background" ? <><p className="le-background-description">干净背景是移除所有前景图层并补全后的场景。它始终位于底部，不能移动。</p><label className="le-background-toggle"><span>显示背景</span><Switch checked={layer.visible} disabled={!canEditLayer(layer.id)} onCheckedChange={visible => patchLayer(layer.id, { visible })} /></label></> : <fieldset disabled={!canEditLayer(layer.id) || layer.locked}>
                            <label className="le-label">排列</label><div className="le-arrange"><IconButton label="置顶" disabled={arrangePosition(layer.id, doc.layers.length - 1) === doc.layers.indexOf(layer)} onClick={() => arrange(layer.id, doc.layers.length - 1)}><svg viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true"><path d="M360-280q-33 0-56.5-23.5T280-360v-400q0-33 23.5-56.5T360-840h400q33 0 56.5 23.5T840-760v400q0 33-23.5 56.5T760-280H360Zm0-80h400v-400H360v400ZM200-200v80q-33 0-56.5-23.5T120-200h80Zm-80-80v-80h80v80h-80Zm0-160v-80h80v80h-80Zm0-160v-80h80v80h-80Zm160 480v-80h80v80h-80Zm160 0v-80h80v80h-80Zm160 0v-80h80v80h-80Z" /></svg></IconButton><IconButton label="上移 (])" disabled={arrangePosition(layer.id, doc.layers.indexOf(layer) + 1) === doc.layers.indexOf(layer)} onClick={() => arrange(layer.id, doc.layers.indexOf(layer) + 1)}><ArrowUp /></IconButton><IconButton label="下移 ([)" disabled={arrangePosition(layer.id, doc.layers.indexOf(layer) - 1) === doc.layers.indexOf(layer)} onClick={() => arrange(layer.id, doc.layers.indexOf(layer) - 1)}><ArrowDown /></IconButton><IconButton label="置底" disabled={arrangePosition(layer.id, bottomIndex) === doc.layers.indexOf(layer)} onClick={() => arrange(layer.id, bottomIndex)}><svg viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true"><path d="M200-120q-33 0-56.5-23.5T120-200v-480h80v480h480v80H200Zm160-240v80q-33 0-56.5-23.5T280-360h80Zm-80-80v-80h80v80h-80Zm0-160v-80h80v80h-80Zm80-160h-80q0-33 23.5-56.5T360-840v80Zm80 480v-80h80v80h-80Zm0-480v-80h80v80h-80Zm160 0v-80h80v80h-80Zm0 480v-80h80v80h-80Zm160-480v-80q33 0 56.5 23.5T840-760h-80Zm0 400h80q0 33-23.5 56.5T760-280v-80Zm0-80v-80h80v80h-80Zm0-160v-80h80v80h-80Z" /></svg></IconButton><span /><IconButton label="水平居中" onClick={() => patchLayer(layer.id, { x: (doc.width - layer.width * layer.scale) / 2 })}><AlignCenterHorizontal /></IconButton><IconButton label="垂直居中" onClick={() => patchLayer(layer.id, { y: (doc.height - layer.height * layer.scale) / 2 })}><AlignCenterVertical /></IconButton></div>
                            <label className="le-label">位置</label><div className="le-position"><NumberField label="X" value={layer.x} unit="px" onChange={x => patchLayer(layer.id, { x })} /><NumberField label="Y" value={layer.y} unit="px" onChange={y => patchLayer(layer.id, { y })} /></div>
                            {([{ key: "scale", label: "缩放", min: 10, max: 400 }, { key: "opacity", label: "不透明度", min: 0, max: 100 }] as const).map(field => <div key={field.key}><label className="le-label" htmlFor={`layer-${field.key}`}>{field.label}</label><div className="le-slider"><input id={`layer-${field.key}`} type="range" min={field.min} max={field.max} value={Math.round(layer[field.key] * 100)} onPointerDown={() => { gesture.current = { kind: "property", initial: copy(doc), clientX: 0, clientY: 0, pan: view }; }} onChange={event => patchLayer(layer.id, { [field.key]: Number(event.target.value) / 100 })} /><NumberField label={field.label} value={layer[field.key] * 100} min={field.min} max={field.max} unit="%" onChange={value => patchLayer(layer.id, { [field.key]: value / 100 })} /></div></div>)}
                            {layer.texts.length > 0 && <TextProperties key={layer.id} layer={layer} active={Math.min(activeText, layer.texts.length - 1)} onActive={setActiveText} onChange={(index, patch) => editText(layer.id, index, patch)} />}
                        </fieldset>}
                    </> : <><p className="le-label">图层</p><p className="le-empty">在画面或列表中选择图层，可移动、缩放或调整不透明度。</p><div className="le-meta"><span>画面</span><span>{input?.width} × {input?.height}</span></div><div className="le-meta"><span>图层</span><span>{doc.layers.filter(item => item.kind !== "background").length}{doc.layers.some(item => item.kind === "background") ? " + 背景" : ""}</span></div></>}</div>
                </div></aside></div>
                {ready && status && <div className="le-error" role="alert">{status}<button type="button" aria-label="关闭提示" onClick={() => setMessage("")}><X size={14} /></button></div>}
                <footer className="le-foot"><span className="le-note"><Info size={13} />移动、隐藏与排序均在本地完成，不额外调用模型</span><div className="le-export">
                    <DropdownMenu.Root>
                        <DropdownMenu.Trigger disabled={!canChangeAll || Boolean(inlineText)}><Download />导出<ChevronDown /></DropdownMenu.Trigger>
                        <DropdownMenu.Portal container={content.current}>
                            <DropdownMenu.Content className="le-context-menu" side="top" align="end" sideOffset={8} aria-label="导出选项">
                                <DropdownMenu.Item disabled={!doc.layers.length || !onImport} onSelect={() => importLayers()}><Import />导入画布</DropdownMenu.Item>
                                <DropdownMenu.Item onSelect={() => void run("正在打包", async () => {
                                    saveAs(await exportLayersZip(copy(historyRef.current.document), assets.current, input?.name ?? "图片"), `${baseName}_图层.zip`);
                                })}><FolderArchive />下载图层 ZIP</DropdownMenu.Item>
                                <DropdownMenu.Item onSelect={() => void run("正在导出", async () => {
                                    const result = await exportLayerDocument(copy(historyRef.current.document), assets.current);
                                    saveAs(result.composite, `${baseName}.png`);
                                })}><FileImage />导出 PNG</DropdownMenu.Item>
                                <DropdownMenu.Item onSelect={() => void run("正在导出", async () => {
                                    saveAs(await exportLayersPsd(copy(historyRef.current.document), assets.current), `${baseName}.psd`);
                                })}><Layers />导出分层 PSD</DropdownMenu.Item>
                                {doc.layers.some(item => item.svg) && <DropdownMenu.Item onSelect={() => void run("正在导出", async () => {
                                    const result = await exportLayerDocument(copy(historyRef.current.document), assets.current);
                                    if (result.svg) saveAs(new Blob([result.svg], { type: "image/svg+xml" }), `${baseName}.svg`);
                                })}><Download />导出 SVG</DropdownMenu.Item>}
                            </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                    <button className="le-primary" disabled={!canChangeAll || Boolean(inlineText)} onClick={() => save(true)}>{busy ? <LoaderCircle className="le-spin" /> : <Save />}{busy || "保存"}</button>
                </div></footer>
                <CanvasDialog title="拆分图层" open={Boolean(splitting)} onClose={() => setSplitting(null)} width={460} zIndex={1200}>
                    <p className="mb-4 text-sm opacity-60">将当前图层交给拆分模型处理，完成后替换此图层。附加提示词可留空。</p>
                    <label className="block text-sm">附加提示词<textarea autoFocus aria-label="附加提示词" className="mt-2 min-h-28 w-full resize-y rounded-md border border-border bg-transparent p-3" placeholder="可选，例如：把人物和手中的物品分开" value={splitPrompt} disabled={Boolean(busy)} onChange={event => setSplitPrompt(event.target.value)} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); confirmSplit(); } }} /></label>
                    {message && <p className="mt-3 text-sm" role="alert">{message}</p>}
                    <div className="mt-5 flex items-center justify-end gap-3">{busy && <span className="mr-auto text-xs opacity-60" role="status">{busy}</span>}<button type="button" className="rounded px-3 py-2 hover:bg-accent" onClick={() => setSplitting(null)}>取消</button><button type="button" className="rounded bg-primary px-3 py-2 text-primary-foreground disabled:opacity-40" disabled={Boolean(busy) || Boolean(splitTask)} onClick={confirmSplit}>确定</button></div>
                </CanvasDialog>
                {cropping && lifetime.current && <CanvasNodeCropDialog open zIndex={1200} dataUrl={cropping.url} image={{ width: Math.max(1, Math.round(cropping.layer.width * cropping.layer.scale)), height: Math.max(1, Math.round(cropping.layer.height * cropping.layer.scale)) }} signal={lifetime.current.signal} onClose={() => setCropping(null)} onConfirm={crop => {
                    const item = cropping.layer;
                    patchLayer(item.id, { crop: { x: item.crop.x + item.crop.width * crop.x, y: item.crop.y + item.crop.height * crop.y, width: item.crop.width * crop.width, height: item.crop.height * crop.height }, x: item.x + item.width * item.scale * crop.x, y: item.y + item.height * item.scale * crop.y, width: item.width * crop.width, height: item.height * crop.height });
                }} />}
                {confirmClose && <div className="le-confirm-scrim"><section role="alertdialog" aria-modal="true" aria-labelledby="layer-close-title" onKeyDown={event => {
                    if (event.key !== "Tab") return;
                    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")], first = buttons[0], last = buttons.at(-1);
                    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
                    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
                }}><h2 id="layer-close-title">保存图层修改？</h2><p>关闭前可保存当前编辑结果。</p><div><button data-cancel autoFocus onClick={() => { setConfirmClose(false); content.current?.focus(); }}>取消</button><button onClick={onClose}>放弃修改</button><button className="le-primary" disabled={!canChangeAll || Boolean(inlineText)} onClick={() => save(true)}>保存并关闭</button></div></section></div>}
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>;
}

function IconButton({ label, children, active, ...props }: { label: string; children: ReactNode; active?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
    return <button type="button" className="le-icon" title={label} aria-label={label} aria-pressed={active} {...props}>{children}</button>;
}

function LayerThumbnail({ layer, assets }: { layer: Layer; assets: LayerAssets }) {
    const ref = useRef<HTMLCanvasElement>(null);
    useLayoutEffect(() => {
        const bitmap = assets.get(layerKey(layer)), canvas = ref.current; if (!bitmap || !canvas) return;
        canvas.width = 72; canvas.height = 72; const context = canvas.getContext("2d")!, crop = layer.crop;
        const factor = Math.min(72 / crop.width, 72 / crop.height);
        context.clearRect(0, 0, 72, 72); context.drawImage(bitmap.image, crop.x, crop.y, crop.width, crop.height, (72 - crop.width * factor) / 2, (72 - crop.height * factor) / 2, crop.width * factor, crop.height * factor);
    }, [layer.svg, layer.sourceId, layer.crop, assets]);
    return <canvas ref={ref} className="le-thumb" aria-hidden />;
}

function NumberField({ label, value, onChange, unit, min, max }: { label: string; value: number; onChange: (value: number) => void; unit?: string; min?: number; max?: number }) {
    const [draft, setDraft] = useState<string>();
    return <label className="le-number"><span>{unit === "px" ? label : null}</span><input type="number" aria-label={unit === "px" ? `${label} 坐标` : label} value={draft ?? Math.round(value * 100) / 100} min={min} max={max}
        onChange={event => setDraft(event.target.value)} onBlur={event => { const next = Number(event.target.value); if (event.target.value.trim() && Number.isFinite(next)) onChange(clamp(next, min ?? -Infinity, max ?? Infinity)); setDraft(undefined); }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} /><span>{unit}</span></label>;
}

function TextProperties({ layer, active, onActive, onChange }: { layer: Layer; active: number; onActive: (index: number) => void; onChange: (index: number, patch: Partial<LayerText>) => Promise<boolean> }) {
    const text = layer.texts[active], [draft, setDraft] = useState(text);
    useEffect(() => setDraft(text), [text]);
    const submit = (patch: Partial<LayerText>) => { setDraft(current => ({ ...current, ...patch })); void onChange(active, patch); };
    return <div className="le-text-properties"><label className="le-label">文字</label>{layer.texts.length > 1 && <select aria-label="文字元素" value={active} onChange={event => onActive(Number(event.target.value))}>{layer.texts.map((item, index) => <option key={index} value={index}>{item.text || `文字 ${index + 1}`}</option>)}</select>}
        <textarea aria-label="文字内容" rows={3} value={draft.text} onChange={event => setDraft({ ...draft, text: event.target.value })} onBlur={() => { if (draft.text !== text.text) submit({ text: draft.text }); }} />
        <label className="le-label" htmlFor="layer-font">字体</label><input id="layer-font" list="layer-fonts" value={draft.family} onChange={event => setDraft({ ...draft, family: event.target.value })} onBlur={() => { if (draft.family !== text.family) submit({ family: draft.family }); }} /><datalist id="layer-fonts">{["Arial", "Georgia", "Times New Roman", "Microsoft YaHei", "SimSun", "sans-serif", "serif", "monospace"].map(family => <option key={family} value={family} />)}</datalist>
        <div className="le-position"><div><label className="le-label">字号</label><NumberField label="字号" value={text.size} min={1} onChange={size => submit({ size })} /></div><div><label className="le-label">字距</label><NumberField label="字距" value={text.spacing} onChange={spacing => submit({ spacing })} /></div></div>
        <label className="le-label">样式</label><div className="le-text-style"><select aria-label="字重" value={text.weight} onChange={event => submit({ weight: event.target.value })}>{["300", "400", "500", "600", "700", "800", "900"].map(weight => <option key={weight}>{weight}</option>)}{!["300", "400", "500", "600", "700", "800", "900"].includes(text.weight) && <option>{text.weight}</option>}</select><IconButton label="斜体" active={text.italic} onClick={() => submit({ italic: !text.italic })}><Italic /></IconButton>{([{ anchor: "start", icon: AlignLeft, label: "左对齐" }, { anchor: "middle", icon: AlignCenter, label: "居中对齐" }, { anchor: "end", icon: AlignRight, label: "右对齐" }]).map(({ anchor, icon: Icon, label }) => <IconButton key={anchor} label={label} active={text.anchor === anchor} onClick={() => submit({ anchor })}><Icon /></IconButton>)}</div>
        <label className="le-label">颜色</label><div className="le-color"><input type="color" aria-label="文字颜色" value={/^#[a-f\d]{6}$/i.test(text.fill) ? text.fill : "#000000"} onChange={event => submit({ fill: event.target.value })} /><input aria-label="文字颜色值" value={draft.fill} onChange={event => setDraft({ ...draft, fill: event.target.value })} onBlur={() => { if (draft.fill !== text.fill) submit({ fill: draft.fill }); }} /></div>
    </div>;
}
