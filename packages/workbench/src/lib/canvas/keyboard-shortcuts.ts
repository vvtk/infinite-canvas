export const canvasShortcutActions = ["selectAll", "copy", "paste", "group", "ungroup", "undo", "redo", "delete", "escape"] as const;

export type CanvasShortcutAction = (typeof canvasShortcutActions)[number];
export type CanvasShortcutBindings = Record<CanvasShortcutAction, string[]>;

export const defaultCanvasShortcutBindings: CanvasShortcutBindings = {
    selectAll: ["mod+a"],
    copy: ["mod+c"],
    paste: ["mod+v"],
    group: ["mod+g"],
    ungroup: ["mod+shift+g"],
    undo: ["mod+z"],
    redo: ["mod+shift+z", "mod+y"],
    delete: ["Delete", "Backspace"],
    escape: ["Escape"],
};

function normalizedKey(key: string) {
    if (key === " ") return "Space";
    if (key.length === 1) return key.toLowerCase();
    return key;
}

export function shortcutFromEvent(event: KeyboardEvent) {
    if (event.isComposing || event.key === "Process" || event.key === "Dead") return null;
    if (["Control", "Meta", "Alt", "Shift"].includes(event.key)) return null;
    const parts: string[] = [];
    if (event.ctrlKey || event.metaKey) parts.push("mod");
    if (event.altKey) parts.push("alt");
    if (event.shiftKey) parts.push("shift");
    parts.push(normalizedKey(event.key));
    return parts.join("+");
}

export function matchesCanvasShortcut(event: KeyboardEvent, shortcut: string) {
    return shortcutFromEvent(event) === shortcut;
}

export function displayCanvasShortcut(shortcut: string, isMac = /Mac|iPhone|iPad/.test(navigator.platform)) {
    return shortcut.split("+").map((part) => part === "mod" ? (isMac ? "⌘" : "Ctrl") : part === "shift" ? (isMac ? "⇧" : "Shift") : part === "alt" ? (isMac ? "⌥" : "Alt") : part.length === 1 ? part.toUpperCase() : part).join("+");
}

export function canvasShortcutLabel(bindings: CanvasShortcutBindings, action: CanvasShortcutAction) {
    return bindings[action].map((shortcut) => displayCanvasShortcut(shortcut)).join(" / ");
}

export const canvasShortcutActionLabels: Record<CanvasShortcutAction, string> = {
    selectAll: "全选节点", copy: "复制节点", paste: "粘贴节点或剪切板文本/图片",
    group: "打组", ungroup: "解散组", undo: "撤销", redo: "重做", delete: "删除选中", escape: "取消选择并关闭浮层",
};

export function isCanvasShortcut(event: KeyboardEvent, bindings: CanvasShortcutBindings, action: CanvasShortcutAction) {
    return bindings[action].some((shortcut) => matchesCanvasShortcut(event, shortcut));
}

export function isCanvasShortcutInput(event: KeyboardEvent) {
    return event.isComposing || event.target instanceof Element && Boolean(event.target.closest("input,textarea,select,[contenteditable]:not([contenteditable='false']),[data-canvas-shortcuts-ignore]"));
}

export function isReservedCanvasShortcut(shortcut: string) {
    return shortcut.split("+").at(-1) === "Space";
}
