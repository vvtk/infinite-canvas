import { parseComposerTokens } from "@infinite-canvas/shared/canvas/config-references";
import { referenceNodes, useSlashMenu, type SlashOptions } from "@workbench/components/agent/slash-menu";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { createPortal } from "react-dom";
import { ImagePreview } from "@workbench/components/ui/image-preview-group";
import { FileText, Image as ImageIcon, Music2, Puzzle, Video } from "lucide-react";

import { canvasThemes } from "@workbench/lib/canvas-theme";
import { isImeComposing, isPlainEnterKey } from "@workbench/lib/keyboard-event";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import type { CanvasResourceReference } from "@workbench/lib/canvas/canvas-resource-references";
import { useImagePreview } from "@workbench/hooks/use-image-preview";
import { getImagePreviewRevision, loadImagePreview, previewUrlFor, subscribeImagePreviews } from "@workbench/services/image-storage";

export type PromptChipReference = Omit<CanvasResourceReference, "kind" | "signal"> & {
    signal?: AbortSignal;
    keywords?: string;
    hidden?: boolean;
    kind: CanvasResourceReference["kind"] | "group" | "file";
    imageUrl?: string;
    unavailable?: boolean;
    promptToken?: string;
    subtitle?: string;
};

type Props = {
    slash?: SlashOptions;
    value: string;
    references: PromptChipReference[];
    onChange: (value: string) => void;
    onSubmit?: () => void;
    className?: string;
    style?: CSSProperties;
    placeholder?: string;
    ariaLabel?: string;
    readOnly?: boolean;
    autoFocus?: boolean;
};

type MentionState = {
    query: string;
    rect: DOMRect | null;
};

type Token =
    | { type: "text"; value: string }
    | { type: "reference"; label: string };

// Prompt-panel contentEditable input: @ references embed thumbnail chips instead of plain label text.
// Serialization uses the stored token, which defaults to the display label in generation panels.
export function CanvasPromptChipInput({ slash, value, references, onChange, onSubmit, className, style, placeholder, ariaLabel, readOnly, autoFocus }: Props) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { menu, handlers } = useSlashMenu(slash);
    const editorRef = useRef<HTMLDivElement>(null);
    const menuId = useId();
    const composingRef = useRef(false);
    // Track the last value emitted to the parent. An identical focused value is this component's own echo,
    // so skip rebuilding to preserve the caret and IME. Rebuild external changes even while focused.
    const lastEmittedRef = useRef(value);
    const [mention, setMention] = useState<MentionState | null>(null);
    const [activeIndex, setActiveIndex] = useState(0);
    const { preview: imagePreview, openImage } = useImagePreview();
    const previewRevision = useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const currentReferences = useRef(references);
    useLayoutEffect(() => { currentReferences.current = references; }, [references]);
    const openReferenceImage = useCallback((reference: PromptChipReference) => {
        const current = currentReferences.current.find((item) => item.active && item.kind === "image" && item.id === reference.id);
        if (current) void openImage({ id: current.id, storageKey: current.storageKey, url: current.sourceUrl, signal: current.signal });
    }, [openImage]);
    useLayoutEffect(() => {
        if (imagePreview && !references.some((reference) => reference.active && reference.id === imagePreview.source.id && reference.storageKey === imagePreview.source.storageKey && reference.sourceUrl === imagePreview.source.url && reference.signal === imagePreview.source.signal)) imagePreview.close();
    }, [references, imagePreview]);

    const activeReferences = useMemo(() => references.filter((item) => item.active && !item.hidden), [references]);
    const referenceByToken = useMemo(() => new Map(references.filter(item => item.active || item.unavailable).map((item) => [item.promptToken ?? item.label, item])), [references]);
    // Agent 草稿只识别带身份的引用，普通生成节点仍按原有标签解析。
    const agent = !!slash;
    const tokens = useMemo((): Token[] => agent
        ? parseComposerTokens(value).map(token => token.type === "text" ? token : { type: "reference", label: token.value })
        : parseTokens(value, [...referenceByToken.keys()].sort((a, b) => b.length - a.length)), [agent, value, referenceByToken]);
    const displayed = useMemo(() => {
        if (!agent) return referenceByToken;
        const map = new Map(referenceByToken);
        for (const token of tokens) {
            if (token.type === "reference" && !map.has(token.label)) map.set(token.label, {
                id: token.label, nodeId: token.label, promptToken: token.label, kind: "file", active: false,
                label: "失效引用", title: "引用已断开或素材已移除", unavailable: true,
            });
        }
        return map;
    }, [agent, referenceByToken, tokens]);

    const candidates = useMemo(() => {
        if (readOnly || !mention) return [];
        const query = mention.query.trim().toLowerCase();
        if (!query) return activeReferences;
        return activeReferences.filter((item) => `${item.label} ${item.title} ${item.kind} ${item.text ?? ""} ${item.subtitle ?? ""} ${item.keywords ?? ""}`.toLowerCase().includes(query));
    }, [mention, activeReferences, readOnly]);

    const showMenu = !!mention && candidates.length > 0;
    useEffect(() => {
        if (!showMenu) return;
        const reposition = (event: Event) => {
            if (event.target instanceof Element && event.target.closest("[data-canvas-resource-mention-menu]")) return;
            setMention(current => current && { ...current, rect: caretRect() });
        };
        window.addEventListener("resize", reposition);
        window.addEventListener("scroll", reposition, true);
        return () => {
            window.removeEventListener("resize", reposition);
            window.removeEventListener("scroll", reposition, true);
        };
    }, [showMenu]);
    useEffect(() => {
        // 画布助手可以引用全画布，未打开候选时只取正文中用到的缩略图。
        for (const token of tokens) {
            const item = token.type === "reference" && displayed.get(token.label);
            if (item && item.kind === "image") void loadImagePreview(item.storageKey);
        }
    }, [tokens, displayed]);

    // Rebuild the DOM from value when unfocused, or when a focused value is an external change rather than an emitted echo.
    useEffect(() => {
        const editor = editorRef.current;
        if (!editor || composingRef.current) return;
        if (editor.contains(document.activeElement) && value === lastEmittedRef.current) {
            // Keep the caret in place while a connected source changes or its preview becomes available.
            for (const chip of editor.querySelectorAll<HTMLElement>("[data-ref-token]")) {
                const token = chip.dataset.refToken!;
                const reference = displayed.get(token);
                if (!reference) continue;
                const next = createReferenceChip(reference, theme, openReferenceImage);
                if (!chip.isEqualNode(next)) chip.replaceWith(next);
            }
            return;
        }
        editor.textContent = "";
        tokens.forEach((token) => {
            if (token.type === "text") {
                if (slash) editor.append(...referenceNodes(token.value));
                else editor.append(document.createTextNode(token.value));
                return;
            }
            const reference = displayed.get(token.label);
            if (reference) editor.append(createReferenceChip(reference, theme, openReferenceImage));
            else editor.append(document.createTextNode(token.label));
        });
        lastEmittedRef.current = value;
    }, [tokens, displayed, theme, value, openReferenceImage, previewRevision]);

    useEffect(() => {
        if (autoFocus && editorRef.current) {
            editorRef.current.focus();
            placeCaretAtEnd(editorRef.current);
        }
    }, [autoFocus]);

    const emit = (next: string) => {
        lastEmittedRef.current = next;
        onChange(next);
    };

    const syncFromEditor = () => {
        const editor = editorRef.current;
        if (!editor) return;
        emit(serializeEditor(editor));
        syncMention();
    };

    const syncMention = () => {
        const text = textBeforeCaret(editorRef.current);
        const match = /@([^\s@]*)$/.exec(text);
        if (!match || !activeReferences.length) {
            closeMention();
            return;
        }
        setMention({ query: match[1] || "", rect: caretRect() });
        setActiveIndex(0);
    };

    const closeMention = () => {
        setMention(null);
        setActiveIndex(0);
    };

    const insertReference = (reference: PromptChipReference) => {
        const editor = editorRef.current;
        if (!editor) return;
        if (!removeActiveMention(editor)) return;
        const chip = createReferenceChip(reference, theme, openReferenceImage);
        const space = document.createTextNode(" ");
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (range) {
            range.insertNode(space);
            range.insertNode(chip);
            range.setStartAfter(space);
            range.collapse(true);
            selection?.removeAllRanges();
            selection?.addRange(range);
        } else {
            editor.append(chip, space);
            placeCaretAtEnd(editor);
        }
        closeMention();
        emit(serializeEditor(editor));
    };

    const showPlaceholder = !value.trim();

    return (
        <div className="relative w-full">
            {menu}
            {showPlaceholder && placeholder ? (
                <div className="pointer-events-none absolute left-3 top-2 text-sm leading-5" style={{ color: theme.node.placeholder }}>
                    {placeholder}
                </div>
            ) : null}
            <div
                {...handlers}
                ref={editorRef}
                contentEditable={!readOnly}
                tabIndex={0}
                aria-controls={showMenu ? menuId : handlers["aria-controls"]}
                aria-activedescendant={showMenu ? `${menuId}-${Math.min(activeIndex, candidates.length - 1)}` : handlers["aria-activedescendant"]}
                aria-readonly={readOnly || undefined}
                suppressContentEditableWarning
                role="textbox"
                aria-multiline="true"
                aria-label={ariaLabel}
                className={`${className || ""} overflow-y-auto whitespace-pre-wrap break-words outline-none`}
                style={{ ...style, cursor: "text" }}
                onPaste={agent ? event => {
                    event.preventDefault();
                    const text = event.clipboardData.getData("text/plain");
                    if (text && !event.clipboardData.files.length) document.execCommand("insertText", false, text);
                } : undefined}
                onInput={() => {
                    if (!composingRef.current) syncFromEditor();
                }}
                onCompositionStart={() => {
                    composingRef.current = true;
                }}
                onCompositionEnd={() => {
                    composingRef.current = false;
                    syncFromEditor();
                }}
                onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
                    if (event.key !== "Escape" || showMenu || !agent) event.stopPropagation();
                    if (readOnly || composingRef.current || isImeComposing(event)) return;
                    if (mention && candidates.length) {
                        if (event.key === "ArrowDown") {
                            event.preventDefault();
                            setActiveIndex((index) => (index + 1) % candidates.length);
                            return;
                        }
                        if (event.key === "ArrowUp") {
                            event.preventDefault();
                            setActiveIndex((index) => (index - 1 + candidates.length) % candidates.length);
                            return;
                        }
                        if (event.key === "Enter" || event.key === "Tab" && !event.shiftKey) {
                            event.preventDefault();
                            insertReference(candidates[Math.min(activeIndex, candidates.length - 1)]);
                            return;
                        }
                        if (event.key === "Escape") {
                            event.preventDefault();
                            closeMention();
                            return;
                        }
                    }
                    if ((event.key === "Backspace" || event.key === "Delete") && deleteAdjacentReference(event.key)) {
                        event.preventDefault();
                        requestAnimationFrame(syncFromEditor);
                        return;
                    }
                    if (isPlainEnterKey(event) && onSubmit) {
                        event.preventDefault();
                        onSubmit();
                        return;
                    }
                    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) requestAnimationFrame(syncMention);
                }}
                onClick={syncMention}
                onBlur={closeMention}
            />
            {!readOnly && mention && candidates.length ? (
                <MentionMenu id={menuId} container={editorRef.current?.closest<HTMLElement>('[role="dialog"]') ?? document.body} rect={mention.rect} references={candidates} activeIndex={Math.min(activeIndex, candidates.length - 1)} theme={theme} onSelect={insertReference} />
            ) : null}
            {imagePreview?.url ? <ImagePreview key={imagePreview.url} src={imagePreview.url} alt="引用图片预览" container={editorRef.current?.closest<HTMLElement>('[role="dialog"]') ?? undefined} onClose={imagePreview.close} /> : null}
        </div>
    );
}

function MentionMenu({ id, container, rect, references, activeIndex, theme, onSelect }: { id: string; container: HTMLElement; rect: DOMRect | null; references: PromptChipReference[]; activeIndex: number; theme: (typeof canvasThemes)[keyof typeof canvasThemes]; onSelect: (reference: PromptChipReference) => void }) {
    const selectedRef = useRef(false);
    const activeItemRef = useRef<HTMLButtonElement | null>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const [menuHeight, setMenuHeight] = useState(0);

    // 首次显示和筛选后按实际高度定位，避免少量候选项向上展开时远离光标。
    useLayoutEffect(() => {
        const box = menuRef.current!;
        if ("showPopover" in box && !box.matches(":popover-open")) box.showPopover();
        setMenuHeight(box.getBoundingClientRect().height);
    }, [references]);

    useEffect(() => {
        activeItemRef.current?.scrollIntoView({ block: "nearest" });
    }, [activeIndex, references]);

    const selectReference = (reference: PromptChipReference) => {
        if (selectedRef.current) return;
        selectedRef.current = true;
        onSelect(reference);
    };

    const stopCanvasInteraction = (event: PointerEvent | MouseEvent) => event.stopPropagation();

    const menuWidth = 256;
    const gap = 6;
    const anchor = rect || new DOMRect(16, 16, 0, 0);
    const left = clamp(anchor.left, 8, window.innerWidth - menuWidth - 8);
    const showAbove = anchor.bottom + gap + menuHeight > window.innerHeight && anchor.top - gap - menuHeight >= 0;
    const top = clamp(showAbove ? anchor.top - gap - menuHeight : anchor.bottom + gap, 8, window.innerHeight - menuHeight - 8);

    return createPortal(
        <div
            ref={menuRef}
            id={id} popover="manual" role="listbox" aria-label="引用节点或附件"
            onWheel={event => event.stopPropagation()}
            data-canvas-resource-mention-menu="true"
            data-canvas-no-zoom
            data-canvas-shortcuts-ignore
            className="pointer-events-auto fixed inset-auto z-[1210] m-0 max-h-56 w-64 max-w-[100vw] overflow-y-auto overscroll-contain rounded-xl border p-1 shadow-2xl backdrop-blur-md"
            style={{ left, top, background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onPointerDown={stopCanvasInteraction}
            onMouseDown={stopCanvasInteraction}
            onClick={(event) => event.stopPropagation()}
        >
            {references.map((reference, index) => {
                const subtitle = reference.subtitle ?? (reference.text || reference.title);
                return <button
                    key={reference.id} id={`${id}-${index}`} role="option" tabIndex={-1} aria-selected={index === activeIndex}
                    ref={index === activeIndex ? activeItemRef : undefined}
                    type="button"
                    title={reference.subtitle ? `${reference.label} · ${reference.subtitle}` : reference.subtitle}
                    className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition"
                    style={{ background: index === activeIndex ? theme.toolbar.activeBg : "transparent", color: index === activeIndex ? theme.toolbar.activeText : theme.node.text }}
                    onPointerDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        selectReference(reference);
                    }}
                    onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        selectReference(reference);
                    }}
                >
                    <ReferencePreview reference={reference} />
                    <span className="min-w-0 flex-1">
                        <span className={reference.subtitle === undefined ? "block font-medium" : "block break-all font-medium"}>{reference.label}</span>
                        {(reference.subtitle === undefined || subtitle) && <span className="block truncate opacity-65">{subtitle}</span>}
                    </span>
                </button>;
            })}
        </div>,
        container,
    );
}

function ReferencePreview({ reference }: { reference: PromptChipReference }) {
    const [failed, setFailed] = useState<string>();
    useEffect(() => { if (reference.kind === "image") void loadImagePreview(reference.storageKey); }, [reference.kind, reference.storageKey]);
    const preview = reference.kind === "image" ? previewUrlFor(reference.storageKey) || reference.imageUrl || reference.sourceUrl : undefined;
    if (preview && preview !== failed) return <img src={preview} alt="" onError={() => setFailed(preview)} className="size-9 rounded-md object-cover" />;
    const Icon = reference.kind === "audio" ? Music2 : reference.kind === "video" ? Video : reference.kind === "image" ? ImageIcon : reference.kind === "group" ? Puzzle : FileText;
    return (
        <span className="grid size-9 shrink-0 place-items-center">
            <Icon className="size-4" />
        </span>
    );
}

function createReferenceChip(reference: PromptChipReference, theme: (typeof canvasThemes)[keyof typeof canvasThemes], onImagePreview: (reference: PromptChipReference) => void) {
    const wrapper: HTMLElement = document.createElement(reference.kind === "image" ? "button" : "span");
    wrapper.contentEditable = "false";
    wrapper.dataset.refToken = reference.promptToken ?? reference.label;
    if (reference.unavailable) wrapper.setAttribute("aria-invalid", "true");
    if (reference.kind === "image") {
        wrapper.title = `${reference.label} · ${reference.title}`;
        wrapper.setAttribute("type", "button");
        wrapper.setAttribute("aria-label", `预览${reference.label}`);
        wrapper.className = "mx-px inline-flex size-6 cursor-pointer items-center justify-center overflow-hidden rounded align-middle";
        const preview = previewUrlFor(reference.storageKey) || reference.imageUrl || reference.sourceUrl;
        if (preview) {
            const image = document.createElement("img");
            image.src = preview;
            image.alt = reference.title;
            image.className = "size-6 rounded object-cover";
            image.onerror = () => { wrapper.textContent = reference.label; };
            wrapper.appendChild(image);
        } else wrapper.textContent = reference.label;
        wrapper.addEventListener("pointerdown", (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            wrapper.closest<HTMLElement>('[contenteditable="true"]')?.focus({ preventScroll: true });
        });
        wrapper.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") event.stopPropagation();
        });
        wrapper.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            onImagePreview(reference);
        });
    } else {
        wrapper.className = "mx-px inline-flex h-6 max-w-40 items-center justify-center overflow-hidden rounded-md border px-1 text-xs leading-none align-middle";
        Object.assign(wrapper.style, { background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text } as CSSProperties);
        wrapper.title = reference.subtitle ? `${reference.title} · ${reference.subtitle}` : reference.text || reference.title;
        const text = document.createElement("span");
        text.className = "block truncate";
        text.textContent = reference.kind === "text" ? reference.text || reference.title : reference.label;
        wrapper.appendChild(text);
    }
    return wrapper;
}

function serializeEditor(editor: HTMLElement) {
    return serializeNodes(editor.childNodes).replace(/﻿/g, "");
}

function serializeNodes(nodes: NodeListOf<ChildNode>) {
    let result = "";
    let previousBlock = false;
    nodes.forEach((node, index) => {
        const element = node instanceof HTMLElement ? node : null;
        const block = element?.tagName === "DIV" || element?.tagName === "P";
        if (index > 0 && (block || previousBlock)) result += "\n";
        previousBlock = block;
        if (node.nodeType === Node.TEXT_NODE) result += node.textContent || "";
        if (!element) return;
        const token = element.dataset.refToken ?? element.dataset.mention;
        if (token) result += token;
        // A lone BR in a blank paragraph keeps the caret visible; the block boundary already represents the line.
        else if (element.tagName === "BR") { if (nodes.length > 1) result += "\n"; }
        else result += serializeNodes(element.childNodes);
    });
    return result;
}

function removeActiveMention(editor: HTMLElement) {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    const text = textBeforeCaret(editor);
    const match = /@([^\s@]*)$/.exec(text);
    if (!match) return;
    range.setStart(range.startContainer, Math.max(0, range.startOffset - (match[1] || "").length - 1));
    range.deleteContents();
    return true;
}

// Chips are atomic contentEditable="false" blocks and are removed as a unit with adjacent Backspace/Delete presses.
function deleteAdjacentReference(key: string) {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !selection.isCollapsed) return false;
    const range = selection.getRangeAt(0);
    const target = adjacentReferenceNode(range, key);
    if (!target) return false;
    const nextCaretNode = document.createTextNode("");
    target.replaceWith(nextCaretNode);
    range.setStart(nextCaretNode, 0);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
}

function adjacentReferenceNode(range: Range, key: string) {
    const container = range.startContainer;
    const offset = range.startOffset;
    const previous = key === "Backspace";
    if (container.nodeType === Node.TEXT_NODE) {
        const text = container.textContent || "";
        if ((previous && offset > 0) || (!previous && offset < text.length)) return null;
        return findReferenceSibling(container, previous);
    }
    const children = Array.from(container.childNodes);
    return findReferenceSibling(children[previous ? offset - 1 : offset] || container, previous, true);
}

function findReferenceSibling(node: Node, previous: boolean, includeSelf = false): HTMLElement | null {
    let current: Node | null = includeSelf ? node : previous ? node.previousSibling : node.nextSibling;
    while (current && current.nodeType === Node.TEXT_NODE && !(current.textContent || "").trim()) current = previous ? current.previousSibling : current.nextSibling;
    return current instanceof HTMLElement && current.dataset.refToken ? current : null;
}

function textBeforeCaret(editor: HTMLElement | null) {
    const selection = window.getSelection();
    const node = selection?.anchorNode;
    if (!selection?.isCollapsed || !node || node.nodeType !== Node.TEXT_NODE || !editor?.contains(node)) return "";
    return node.textContent?.slice(0, selection.anchorOffset) ?? "";
}

function caretRect(): DOMRect | null {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return null;
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    if (rect.width || rect.height || rect.left || rect.top) return rect;
    // Empty lines and editors produce a zero-sized range, so fall back to the editor bounds.
    const editor = closestEditor(range.startContainer);
    return editor ? editor.getBoundingClientRect() : null;
}

function closestEditor(node: Node) {
    const element = node instanceof Element ? node : node.parentElement;
    return element?.closest("[contenteditable='true']") || null;
}

function placeCaretAtEnd(element: HTMLElement) {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
}

// Split value into text fragments and matching active labels, which are already sorted by descending length.
function parseTokens(value: string, labels: string[]): Token[] {
    if (!labels.length) return value ? [{ type: "text", value }] : [];
    const escaped = labels.map(escapeRegExp).join("|");
    const pattern = new RegExp(`(${escaped})`, "g");
    const tokens: Token[] = [];
    let lastIndex = 0;
    for (const match of value.matchAll(pattern)) {
        if (match.index === undefined) continue;
        if (match.index > lastIndex) tokens.push({ type: "text", value: value.slice(lastIndex, match.index) });
        tokens.push({ type: "reference", label: match[0] });
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < value.length) tokens.push({ type: "text", value: value.slice(lastIndex) });
    return tokens;
}

function escapeRegExp(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function clamp(value: number, min: number, max: number) {
    if (max < min) return min;
    return Math.min(Math.max(value, min), max);
}
