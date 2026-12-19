import { localSkills, publicSkills, type SkillChoice } from "@workbench/services/agent/skills";
import { useCloudSession } from "@workbench/services/cloud/runtime";
import { displayReferences, referenceText, referencesIn } from "@infinite-canvas/shared/agent-references";
import { usePluginStore } from "@workbench/stores/use-plugin-store";
import { ownerOf, useCreativeProjects } from "@workbench/stores/use-creative-project-store";
import { isImeComposing } from "@workbench/lib/keyboard-event";
import type { ReferenceScope } from "@workbench/services/agent/references";
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Check, ChevronRight, Wrench, Image, Globe, Layers, Box, type LucideIcon } from "lucide-react";
import type { CanvasTheme } from "@infinite-canvas/plugin-sdk";

export type SlashItem = {
    id: string;
    label: string;
    icon: LucideIcon;
    detail?: string;
    group?: "工具" | "Skills";
    source?: string;
    checked?: boolean;
    forward?: boolean;
    children?: SlashItem[];
    emptyText?: string;
    onOpen?: () => void;
    run?: () => void;
    insert?: string;
};
type TextDraft = { value: string; change(text: string): void };
export type SlashOptions = {
    textarea?: TextDraft;
    scope?: ReferenceScope;
    items: (parent: string) => SlashItem[];
    onSelect?: (parent: string) => void;
    theme?: CanvasTheme;
};
type Editor = HTMLTextAreaElement | HTMLDivElement;

function caret(editor: Editor) {
    if (editor instanceof HTMLTextAreaElement) {
        if (editor.readOnly || editor.selectionStart !== editor.selectionEnd) return;
        return { node: null, text: editor.value, offset: editor.selectionStart };
    }
    const selection = window.getSelection();
    const node = selection?.anchorNode;
    if (!editor.isContentEditable || !selection?.isCollapsed || !node || node.nodeType !== Node.TEXT_NODE || !editor.contains(node)) return;
    return { node, text: node.textContent ?? "", offset: selection.anchorOffset };
}

export function referenceNodes(text: string) {
    const nodes: Node[] = [];
    let from = 0;
    for (const ref of referencesIn(text)) {
        const chip = document.createElement("span");
        chip.contentEditable = "false";
        chip.dataset.mention = ref.raw;
        chip.className = "rounded-md bg-accent px-1 text-accent-foreground";
        chip.textContent = `[${ref.label}]`;
        nodes.push(document.createTextNode(text.slice(from, ref.index)), chip);
        from = ref.index + ref.raw.length;
    }
    return [...nodes, document.createTextNode(text.slice(from))];
}

// Textareas cannot embed chips. Keep opaque IDs in the draft, not in the visible
// string. Reattach only untouched ranges, so typing a label never selects a skill.
function visibleRefs(value: string) {
    let hidden = 0;
    return referencesIn(value).map(({ raw, label, index }) => {
        const start = index - hidden, end = start + label.length + 2;
        hidden += raw.length - (end - start);
        return { raw, start, end };
    });
}
function editText(value: string, next: string, caret: number) {
    if (!value.includes("](")) return next;
    const before = displayReferences(value);
    const delta = next.length - before.length;
    let prefix = 0;
    while (prefix < Math.min(caret, caret - delta) && prefix < before.length && next[prefix] === before[prefix]) prefix++;
    for (const ref of visibleRefs(value).reverse()) {
        const shift = ref.end <= prefix ? 0 : delta;
        if (ref.end > prefix && ref.start + delta < caret) continue;
        const from = ref.start + shift, to = ref.end + shift;
        if (next.slice(from, to) === before.slice(ref.start, ref.end)) next = next.slice(0, from) + ref.raw + next.slice(to);
    }
    return next;
}

// Replace only this text run. Never rebuild the editor (it may contain @ chips).
function replace(editor: Editor, from: number, to: number, text: string, draft?: TextDraft) {
    if (editor instanceof HTMLTextAreaElement) {
        if (!draft) return;
        const next = editor.value.slice(0, from) + text + editor.value.slice(to);
        draft.change(editText(draft.value, next, from + text.length));
        editor.setRangeText(displayReferences(text), from, to, "end");
        return;
    } else {
        const selection = window.getSelection()!;
        const node = selection.anchorNode as Text;
        if (text) {
            const nodes = referenceNodes(text);
            const tail = node.splitText(to);
            node.deleteData(from, to - from);
            tail.before(...nodes);
            selection.collapse(nodes.at(-1)!, 1);
        } else {
            node.deleteData(from, to - from);
            selection.collapse(node, from);
        }
        if (!editor.textContent && !editor.querySelector('[contenteditable="false"],br')) editor.replaceChildren();
    }
    editor.dispatchEvent(new Event("input", { bubbles: true }));
}

const separator = /[ \u00a0\u3000\n]$/;

// A new text node after a chip is not a new line. Walk back to the nearest
// character, non-editable chip, or hard break in the same editing host.
function startsAfterSeparator(editor: Editor, node: Node) {
    while (node !== editor) {
        const prev = node.previousSibling;
        if (!prev) {
            const parent = node.parentNode;
            if (!parent || parent instanceof HTMLDivElement || parent instanceof HTMLParagraphElement) return true;
            node = parent;
            continue;
        }
        if (prev instanceof HTMLElement && prev.contentEditable === "false") return false;
        if (prev instanceof HTMLBRElement || prev instanceof HTMLDivElement || prev instanceof HTMLParagraphElement) return true;
        if (prev.textContent) return separator.test(prev.textContent);
        node = prev;
    }
    return true;
}

function match(editor: Editor) {
    const point = caret(editor);
    if (!point) return;
    const prefix = point.text.slice(0, point.offset);
    const result = /\/([\p{L}\p{N}_-]*)$/u.exec(prefix);
    if (!result || /^[\/\\]/.test(point.text.slice(point.offset))) return;
    const start = result.index;
    if (start && !separator.test(prefix[start - 1])) return;
    if (!start && point.node && !startsAfterSeparator(editor, point.node)) return;
    return { editor, ...point, query: result[1], start };
}

function search(items: SlashItem[], query: string) {
    if (!query) return items;
    const q = query.toLowerCase();
    const rank = (row: SlashItem) => {
        const names = [row.label.toLowerCase(), row.id.toLowerCase()];
        if (row.group === "Skills") names.push(names[0].replaceAll(" ", "-"));
        if (names.includes(q)) return 0;
        if (names.some(name => name.startsWith(q))) return 1;
        if (names.some(name => name.includes(q))) return 2;
        return `${row.detail ?? ""} ${row.source ?? ""} ${row.group ?? ""}`.toLowerCase().includes(q) ? 3 : 4;
    };
    const matches = items.map(row => ({ row, rank: rank(row) })).filter(entry => entry.rank < 4).sort((a, b) => a.rank - b.rank);
    // Keep each heading together, with the best-matching section first.
    const groups = new Map<SlashItem["group"], SlashItem[]>();
    for (const { row } of matches) {
        if (!groups.has(row.group)) groups.set(row.group, []);
        groups.get(row.group)!.push(row);
    }
    return [...groups.values()].flat();
}

export function useSlashMenu(options?: SlashOptions) {
    const id = useId();
    const [trigger, setTrigger] = useState<ReturnType<typeof match>>();
    const [parent, setParent] = useState("");
    const [index, setIndex] = useState(0);
    const list = useRef<HTMLDivElement>(null);
    const editor = options && trigger?.editor;
    const { canvasId, projectId: draft, model, groupId, node, cad } = options?.scope ?? {};
    const descriptions = node?.descriptions, labels = node?.labels;
    const projectId = useCreativeProjects(state => editor && canvasId ? ownerOf(`canvas:${canvasId}`, state)?.id : draft);
    const [tools, setTools] = useState<SlashItem[]>([]);
    useEffect(() => {
        if (!editor) return;
        let controller: AbortController;
        const refresh = async () => {
            controller?.abort();
            controller = new AbortController();
            const { signal } = controller;
            try {
                const { availableTools } = await import("@workbench/services/agent/references");
                const list = await availableTools({ canvasId, projectId, groupId, model, cad,
                    node: descriptions && labels && canvasId ? { canvasId, descriptions, labels } : undefined }, signal);
                if (!signal.aborted) setTools(list.map(row => ({ ...row, group: "工具",
                    icon: row.id === "generate_image" ? Image : row.id === "web_search" ? Globe : row.id.startsWith("canvas_") ? Layers : Wrench,
                    insert: referenceText({ ...row, kind: "tool" }),
                })));
            } catch { if (!signal.aborted) setTools([]); }
        };
        void refresh();
        const unsubscribe = canvasId && !descriptions ? usePluginStore.subscribe(refresh) : undefined;
        return () => { controller.abort(); unsubscribe?.(); setTools([]); };
    }, [editor, canvasId, projectId, groupId, model, descriptions, labels, cad]);
    const cloud = useCloudSession();
    const [local, setLocal] = useState<SkillChoice[]>([]);
    const [shared, setShared] = useState<SkillChoice[]>([]);
    useEffect(() => {
        if (!editor) return;
        const controller = new AbortController();
        const { signal } = controller;
        void localSkills(projectId, groupId, signal).then(rows => { if (!signal.aborted) setLocal(rows); }).catch(() => {});
        void publicSkills(signal, setShared).catch(() => {});
        return () => { controller.abort(); setLocal([]); setShared([]); };
    }, [editor, projectId, groupId, cloud?.key, cloud?.userId]);
    const items = editor && options ? [...options.items(parent), ...tools, ...[...local, ...shared].map((row): SlashItem => ({
        ...row, id: `${row.kind}:${row.id}`, group: "Skills", icon: Box, insert: referenceText(row),
    }))] : [];
    const branch = items.find(row => row.id === parent);
    const rows = branch?.children ?? search(items, trigger?.query ?? "");
    const active = Math.min(index, rows.length - 1);
    const reset = (next?: typeof trigger) => { setTrigger(next); setIndex(0); setParent(""); };
    const back = () => { setParent(""); setIndex(Math.max(0, search(items, trigger?.query ?? "").indexOf(branch!))); };
    const choose = (item: SlashItem) => {
        if (!editor || !trigger) return;
        const current = match(editor);
        if (!current || current.start !== trigger.start || current.query !== trigger.query || current.node !== trigger.node) return reset();
        if (item.children) { setParent(item.id); setIndex(0); item.onOpen?.(); return; }
        replace(editor, current.start, current.offset, item.insert ? `${item.insert} ` : "", options?.textarea);
        reset();
        item.run?.();
        options?.onSelect?.(parent);
    };
    useLayoutEffect(() => {
        if (!editor || !list.current) return;
        const box = list.current;
        const anchor = editor.closest<HTMLElement>("[data-agent-composer]") ?? editor;
        // A manual popover stays above transformed nodes and inside a modal's focus boundary.
        box.showPopover?.();
        let frame = 0;
        const position = () => {
            if (document.activeElement !== editor || !anchor.getClientRects().length || editor.closest('[inert]')) return setTrigger(undefined);
            const r = anchor.getBoundingClientRect();
            const viewport = window.visualViewport;
            const top = viewport?.offsetTop ?? 0;
            const bottom = top + (viewport?.height ?? window.innerHeight);
            const above = r.top - top - 18, below = bottom - r.bottom - 18;
            // Keep the list above the composer while filtering; flip only near the viewport edge.
            const up = above >= 3 * 36 + 12 || above >= below;
            const width = Math.min(r.width, document.documentElement.clientWidth - 16);
            const style = box.style;
            style.width = `${width}px`;
            style.left = `${Math.max(8, Math.min(r.left, document.documentElement.clientWidth - width - 8))}px`;
            style.maxHeight = `${Math.max(0, Math.min(400, up ? above : below))}px`;
            style.top = up ? "auto" : `${r.bottom + 10}px`;
            style.bottom = up ? `${window.innerHeight - r.top + 10}px` : "auto";
            frame = requestAnimationFrame(position);
        };
        const outside = (event: PointerEvent) => {
            if (!event.composedPath().includes(box)) setTrigger(undefined);
        };
        document.addEventListener("pointerdown", outside, true);
        position();
        return () => {
            cancelAnimationFrame(frame);
            document.removeEventListener("pointerdown", outside, true);
        };
    }, [editor]);
    useLayoutEffect(() => {
        const box = list.current;
        if (!box) return;
        if (!active) box.scrollTop = 0;
        else box.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    }, [active, parent, trigger]);

    const onKeyDownCapture = (e: KeyboardEvent<Editor>) => {
        if (isImeComposing(e) || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key === "Backspace" || e.key === "Delete") {
            const point = caret(e.currentTarget);
            if (!point) return;
            const { text, offset, node } = point;
            const previous = e.key === "Backspace";
            const ref = options?.textarea && visibleRefs(options.textarea.value).find(r => previous
                ? r.end === offset || r.end === offset - 1 && text[offset - 1] === " " : r.start === offset);
            const chip = previous && offset === 1 && text === " " ? node?.previousSibling : null;
            if (ref) {
                replace(e.currentTarget, ref.start, previous ? offset : ref.end, "", options?.textarea);
                reset();
            } else if (chip instanceof HTMLElement && chip.dataset.mention && !chip.dataset.referenceId) {
                chip.remove();
                replace(e.currentTarget, 0, 1, "");
            } else return;
            e.preventDefault();
            e.stopPropagation();
            return;
        }
        if (!editor) return;
        const row = rows[active];
        if (row?.forward && (e.key === "ArrowRight" || e.key === " " && [row.id, row.label].includes(trigger?.query.toLowerCase() ?? ""))) {
            choose(row);
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (rows.length) setIndex((active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
        } else if (e.key === "Escape") branch ? back() : reset();
        else if (e.key === "ArrowLeft" && branch) back();
        else if (e.key === "Enter" || e.key === "Tab" || (e.key === "ArrowRight" && rows[active]?.children)) {
            if (rows[active]) choose(rows[active]);
        } else {
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) reset();
            return;
        }
        e.preventDefault();
        e.stopPropagation();
    };
    const theme = options?.theme;
    const muted = theme ? `color-mix(in srgb, ${theme.node.muted} 85%, ${theme.node.panel})`
        : "color-mix(in srgb, var(--popover-foreground) 55%, transparent)";
    const handlers = options ? {
        onInputCapture: (e: React.FormEvent<Editor>) => {
            if (!options.textarea && !(e.nativeEvent as InputEvent).isComposing) reset(match(e.currentTarget));
        },
        onCompositionEndCapture: (e: React.CompositionEvent<Editor>) => reset(match(e.currentTarget)),
        onKeyDownCapture, onBlurCapture: () => reset(), onPointerDownCapture: () => reset(),
        "aria-controls": editor ? id : undefined,
        "aria-activedescendant": editor && active >= 0 ? `${id}-${active}` : undefined,
    } : {};
    const menu = editor && createPortal(<div ref={list} popover="manual" id={id} role="listbox" aria-label="命令、工具和技能"
        data-canvas-shortcuts-ignore data-canvas-no-zoom onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.preventDefault()}
        onWheel={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
        className="pointer-events-auto fixed inset-auto z-[1500] m-0 overflow-y-auto overscroll-contain rounded-[24px] border bg-popover text-[15px] font-normal leading-5 text-popover-foreground"
        style={{ padding: 5, background: theme?.node.panel, color: theme?.node.text ?? "color-mix(in srgb, var(--popover-foreground) 80%, var(--popover))", borderColor: theme?.node.stroke ?? "color-mix(in srgb, currentColor 9%, transparent)", scrollbarWidth: "thin", scrollbarColor: "color-mix(in srgb, currentColor 18%, transparent) transparent" }}>
        {branch && <button type="button" tabIndex={-1} className="flex h-9 w-full items-center gap-3 px-3" onClick={back}><ArrowLeft size={16} />{branch.label}</button>}
        {rows.map(({ icon: Icon, ...row }, i) => <Fragment key={row.id}>
            {row.group && rows[i - 1]?.group !== row.group && <div className="flex h-9 items-center px-3 text-sm" style={{ color: muted }}>{row.group}</div>}
            <button type="button" role="option" aria-selected={i === active} id={`${id}-${i}`} tabIndex={-1} title={row.detail}
                className="flex h-9 w-full items-center gap-2.5 rounded-full px-3 text-left whitespace-nowrap"
                style={{ background: i === active ? theme?.toolbar.activeBg ?? "color-mix(in srgb, currentColor 6%, transparent)" : undefined }}
                onMouseMove={() => setIndex(i)} onClick={() => choose(rows[i])}>
                <Icon size={17} className="shrink-0" strokeWidth={1.65} />
                <span className="min-w-0 shrink-0 truncate" style={{ maxWidth: "calc(100% - 6rem)" }}>{row.label}</span>
                <span className="min-w-0 flex-1 truncate" style={{ color: muted }}>{row.detail}</span>
                {row.children || row.forward && !row.checked ? <ChevronRight className="size-4 shrink-0" style={{ color: muted }} /> : row.checked ? <Check className="size-4 shrink-0" /> : row.source && <span className="shrink-0 text-sm" style={{ color: muted }}>{row.source}</span>}
            </button>
        </Fragment>)}
        {!rows.length && <div className="px-3 py-2 text-sm" style={{ color: muted }}>{branch?.emptyText ?? "未找到匹配项"}</div>}
    </div>, editor.closest('[role="dialog"]') ?? document.body);
    // Batch a controlled textarea's value and trigger in the same React event phase.
    const onTextChange = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
        const target = event.currentTarget;
        const draft = options?.textarea;
        if (draft) draft.change(editText(draft.value, target.value, target.selectionStart));
        if (!(event.nativeEvent as InputEvent).isComposing) reset(match(target));
    };
    return { handlers, menu, onTextChange };
}
