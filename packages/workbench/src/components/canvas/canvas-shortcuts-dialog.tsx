import { useEffect, useState } from "react";
import { Keyboard, RotateCcw } from "lucide-react";
import { canvasShortcutActions, canvasShortcutActionLabels, canvasShortcutLabel, shortcutFromEvent } from "@workbench/lib/canvas/keyboard-shortcuts";
import type { CanvasShortcutAction } from "@workbench/lib/canvas/keyboard-shortcuts";
import { useCanvasShortcutStore } from "@workbench/stores/canvas/use-canvas-shortcut-store";

export function CanvasShortcutsDialogContent({ open }: { open: boolean }) {
    const { bindings, setBinding, resetBindings } = useCanvasShortcutStore();
    const [recording, setRecording] = useState<CanvasShortcutAction | null>(null);
    const [error, setError] = useState("");
    useEffect(() => {
        if (!open) { setRecording(null); setError(""); }
    }, [open]);
    useEffect(() => {
        if (!open || !recording) return;
        const record = (event: KeyboardEvent) => {
            event.preventDefault();
            event.stopImmediatePropagation();
            if (event.repeat) return;
            const shortcut = shortcutFromEvent(event);
            if (!shortcut) return;
            setError(setBinding(recording, shortcut) ? "" : "快捷键冲突：已被其他操作或固定空格手势使用，请重新设置。");
            setRecording(null);
        };
        window.addEventListener("keydown", record, true);
        return () => window.removeEventListener("keydown", record, true);
    }, [open, recording, setBinding]);
    return <div className="space-y-1 border-b pb-3">
        <div className="flex justify-end"><button type="button" className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-muted" onClick={() => { resetBindings(); setRecording(null); setError(""); }}><RotateCcw className="size-4" />重置快捷键</button></div>
        {canvasShortcutActions.map((action) => <div key={action} className="flex min-h-11 items-center justify-between gap-3 px-1">
            <span>{canvasShortcutActionLabels[action]}</span>
            <button type="button" aria-label={`设置${canvasShortcutActionLabels[action]}快捷键`} aria-pressed={recording === action} className="flex shrink-0 items-center gap-2 rounded px-2 py-1.5 hover:bg-muted" onClick={() => { setRecording(recording === action ? null : action); setError(""); }}><Keyboard className="size-4" />{recording === action ? "请按下快捷键…" : canvasShortcutLabel(bindings, action)}</button>
        </div>)}
        {error && <p role="alert" className="px-1 text-xs text-destructive">{error}</p>}
        <div className="mt-3 space-y-1 border-t pt-3">
            <p className="px-1 text-sm font-medium">固定鼠标操作</p>
            <div className="flex min-h-11 items-center justify-between gap-3 px-1">
                <span>打开「选择节点」弹窗</span>
                <span className="shrink-0 text-muted-foreground">双击画布空白处</span>
            </div>
        </div>
        <p className="px-1 pt-2 text-xs opacity-55">点击快捷键即可修改；Ctrl 与 Cmd 通用。固定手势不可修改。遮罩与拆图中的撤销、重做及删除使用相同配置，只作用于当前编辑器。</p>
    </div>;
}
