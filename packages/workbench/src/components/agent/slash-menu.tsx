import { Fragment, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Check, ChevronRight, type LucideIcon } from "lucide-react";
import type { CanvasTheme } from "@infinite-canvas/plugin-sdk";

export type SlashItem = {
    id: string;
    label: string;
    icon: LucideIcon;
    detail?: string;
    group?: "工具" | "Skills";
    source?: string;
    checked?: boolean;
    children?: SlashItem[];
    run?: () => void;
    insert?: string;
};
export type SlashOptions = { items: () => SlashItem[]; theme?: CanvasTheme };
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

// Replace only this text run. Never rebuild the editor (it may contain @ chips).
function replace(editor: Editor, from: number, to: number, text: string) {
    if (editor instanceof HTMLTextAreaElement) {
        editor.setRangeText(text, from, to, "end");
    } else {
        const selection = window.getSelection()!;
        const node = selection.anchorNode as Text;
        node.replaceData(from, to - from, text);
        selection.collapse(node, from + text.length);
        if (!editor.textContent && !editor.querySelector('[contenteditable="false"],br')) editor.replaceChildren();
    }
    editor.dispatchEvent(new Event("input", { bubbles: true }));
}

function match(editor: Editor) {
    const point = caret(editor);
    if (!point) return;
    const prefix = point.text.slice(0, point.offset);
    const result = /(?:^|[\s\p{Script=Han}，。！？、：；（])\/([\p{L}\p{N}_-]*)$/u.exec(prefix);
    if (!result || /^[\/\\]/.test(point.text.slice(point.offset))) return;
    return { editor, ...point, query: result[1], start: prefix.lastIndexOf("/") };
}

function search(items: SlashItem[], query: string) {
    if (!query) return items;
    const q = query.toLowerCase();
    const rank = (row: SlashItem) => {
        const names = [row.label.toLowerCase(), row.id.toLowerCase()];
        if (names.includes(q)) return 0;
        if (names.some(name => name.startsWith(q))) return 1;
        if (names.some(name => name.includes(q))) return 2;
        return `${row.detail ?? ""} ${row.source ?? ""} ${row.group ?? ""}`.toLowerCase().includes(q) ? 3 : 4;
    };
    return items.map(row => ({ row, rank: rank(row) })).filter(entry => entry.rank < 4).sort((a, b) => a.rank - b.rank).map(entry => entry.row);
}

export function useSlashMenu(options?: SlashOptions) {
    const id = useId();
    const [trigger, setTrigger] = useState<ReturnType<typeof match>>();
    const [parent, setParent] = useState("");
    const [index, setIndex] = useState(0);
    const list = useRef<HTMLDivElement>(null);
    const editor = options && trigger?.editor;
    const items = editor && options ? options.items() : [];
    const branch = items.find(row => row.id === parent);
    const rows = branch?.children ?? search(items, trigger?.query ?? "");
    const active = Math.min(index, rows.length - 1);
    const reset = (next?: typeof trigger) => { setTrigger(next); setIndex(0); setParent(""); };
    const back = () => { setParent(""); setIndex(Math.max(0, search(items, trigger?.query ?? "").indexOf(branch!))); };
    const choose = (item: SlashItem) => {
        if (!editor || !trigger) return;
        const current = match(editor);
        if (!current || current.start !== trigger.start || current.query !== trigger.query || current.node !== trigger.node) return reset();
        if (item.children) { setParent(item.id); setIndex(0); return; }
        replace(editor, current.start, current.offset, item.insert ? `${item.insert} ` : "");
        reset();
        item.run?.();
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
            const up = above >= Math.min(400, box.scrollHeight + 2) || above >= below;
            const width = Math.min(r.width, document.documentElement.clientWidth - 16);
            const style = box.style;
            style.width = `${width}px`;
            style.left = `${Math.max(8, Math.min(r.left, document.documentElement.clientWidth - width - 8))}px`;
            style.maxHeight = `${Math.max(0, Math.min(400, up ? above : below))}px`;
            style.top = up ? "auto" : `${r.bottom + 10}px`;
            style.bottom = up ? `${window.innerHeight - r.top + 10}px` : "auto";
            frame = requestAnimationFrame(position);
        };
        position();
        return () => cancelAnimationFrame(frame);
    }, [editor]);
    useLayoutEffect(() => {
        const box = list.current;
        if (!box) return;
        if (!active) box.scrollTop = 0;
        else box.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    }, [active, parent, trigger]);

    const onKeyDownCapture = (e: KeyboardEvent<Editor>) => {
        if (!editor || e.nativeEvent.isComposing || e.keyCode === 229 || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (rows.length) setIndex((active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
        } else if (e.key === "Escape") branch ? back() : reset();
        else if (e.key === "ArrowLeft" && branch) back();
        else if (e.key === "Enter" || e.key === "Tab" || (e.key === "ArrowRight" && rows[active]?.children)) {
            if (rows[active]) choose(rows[active]); else reset();
        } else {
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) reset();
            return;
        }
        e.preventDefault();
        e.stopPropagation();
    };
    const theme = options?.theme;
    const muted = theme?.node.muted ?? "color-mix(in srgb, var(--popover-foreground) 52%, transparent)";
    const handlers = options ? {
        onInputCapture: (e: React.FormEvent<Editor>) => { if (!(e.nativeEvent as InputEvent).isComposing) reset(match(e.currentTarget)); },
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
                {row.children ? <ChevronRight className="size-4 shrink-0" style={{ color: muted }} /> : row.checked ? <Check className="size-4 shrink-0" /> : row.source && <span className="shrink-0 text-sm" style={{ color: muted }}>{row.source}</span>}
            </button>
        </Fragment>)}
        {!rows.length && <div className="px-3 py-2 text-sm" style={{ color: muted }}>未找到匹配项</div>}
    </div>, editor.closest('[role="dialog"]') ?? document.body);
    return { handlers, menu };
}
