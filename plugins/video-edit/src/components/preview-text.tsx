import { useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { AlignCenter, AlignLeft, AlignRight, Bold, Check, ChevronDown, Italic, Palette, Underline } from "lucide-react";
import { Popover } from "radix-ui";
import { fontFamilies, fontSizeOptions, textFontSizes, type TextClip, type TextStyle } from "@infinite-canvas/video-runtime/timeline";
import { fontStack, layoutText } from "../lib/render-text";
import { applyTextStyle, editText } from "../lib/timeline";
import { useEditor, useTransport } from "./editor-context";
import { ToolButton } from "./tool-button";

function NumberField({ value, label, list, onSave }: { value: number; label: string; list?: string; onSave(value: number): void }) {
    return <input key={value} aria-label={label} type="number" min={list ? 1 : 0} step="any" defaultValue={value} list={list}
        onBlur={({ currentTarget: input }) => {
            if (input.validity.valid && Number.isFinite(input.valueAsNumber) && input.valueAsNumber !== value) onSave(input.valueAsNumber);
            else input.value = String(value);
        }} onKeyDown={event => {
            if (event.key === "Escape") { event.stopPropagation(); event.currentTarget.value = String(value); }
            if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
        }} />;
}

function SizePicker({ value, onSave }: { value: number; onSave(value: number): void }) {
    const listId = useId();
    const highlighted = useRef<HTMLButtonElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState<string | null>(null);
    const [active, setActive] = useState<number | null>(null);
    const [custom, setCustom] = useState<number[]>([]);
    const options = useMemo(() => fontSizeOptions(value, custom), [custom, value]);
    function finish(next: number | null) {
        setOpen(false);
        setDraft(null);
        setActive(null);
        if (next === null || !Number.isFinite(next) || next <= 0 || next > 600) return;
        const normalized = Math.round(next * 100) / 100;
        if (!normalized || normalized === value) return;
        if (!textFontSizes.includes(normalized) && !custom.includes(normalized)) setCustom([...custom, normalized]);
        onSave(normalized);
    }
    return <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Anchor asChild><div className="ve-size-field" data-open={open}>
            <input ref={input} role="combobox" aria-label="字号" aria-expanded={open} aria-controls={open ? listId : undefined}
                aria-activedescendant={open && active !== null ? `${listId}-${active}` : undefined} inputMode="decimal" autoComplete="off"
                value={draft ?? String(value)} onFocus={event => { event.currentTarget.select(); setOpen(true); }} onClick={() => setOpen(true)}
                onChange={event => { setDraft(event.target.value); setActive(null); setOpen(true); }}
                onBlur={() => finish(draft === null ? null : Number(draft))} onKeyDown={event => {
                    event.stopPropagation();
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                        event.preventDefault();
                        const index = options.indexOf(active ?? value) + (event.key === "ArrowDown" ? 1 : -1);
                        setActive(options[Math.max(0, Math.min(options.length - 1, index))]);
                        setOpen(true);
                        requestAnimationFrame(() => highlighted.current?.scrollIntoView({ block: "nearest" }));
                    } else if (event.key === "Enter" || event.key === "Escape") {
                        event.preventDefault();
                        finish(event.key === "Escape" ? null : active ?? Number(event.currentTarget.value));
                        event.currentTarget.select();
                    }
                }} />
            <button type="button" tabIndex={-1} aria-label="选择字号" aria-expanded={open} onMouseDown={event => event.preventDefault()} onClick={() => {
                if (open) finish(draft === null ? null : Number(draft));
                else { input.current?.focus(); input.current?.select(); setOpen(true); }
            }}><ChevronDown size={15} /></button>
        </div></Popover.Anchor>
        <Popover.Portal><Popover.Content className="ve-text-menu ve-size-menu" sideOffset={5} align="end" collisionPadding={8}
            onOpenAutoFocus={event => {
                event.preventDefault();
                requestAnimationFrame(() => highlighted.current?.scrollIntoView({ block: "center" }));
            }} onCloseAutoFocus={event => event.preventDefault()}
            onInteractOutside={event => { if (input.current?.parentElement?.contains(event.target as Node)) event.preventDefault(); }}
            onEscapeKeyDown={event => { event.preventDefault(); event.stopPropagation(); finish(null); input.current?.select(); }}>
            <div id={listId} className="ve-size-options" role="listbox" aria-label="字号选项">
                {options.map(size => <button key={size} id={`${listId}-${size}`} type="button" role="option" tabIndex={-1}
                    aria-selected={size === value} data-active={size === active}
                    ref={size === (active ?? value) ? highlighted : undefined}
                    onMouseDown={event => event.preventDefault()} onClick={() => { finish(size); input.current?.select(); }}>
                    {size}{size === value && <Check size={16} aria-hidden />}
                </button>)}
            </div>
        </Popover.Content></Popover.Portal>
    </Popover.Root>;
}

function TextTools({ clip, position }: { clip: TextClip; position: CSSProperties }) {
    const { session } = useEditor();
    const { style } = clip;
    const [query, setQuery] = useState("");
    const commit = (patch: Parameters<typeof editText>[2]) => session.commit(editText(session.getSnapshot().timeline, clip.id, patch));
    const change = (style: Partial<TextStyle>) => commit({ style });
    return <div className="ve-text-tools" role="toolbar" aria-label="文字样式" style={position} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
        <Popover.Root onOpenChange={() => setQuery("")}>
            <Popover.Trigger className="ve-button ve-family" aria-label="字体">{style.fontFamily}<ChevronDown size={12} /></Popover.Trigger>
            <Popover.Portal><Popover.Content className="ve-text-menu ve-font-menu" sideOffset={8} align="start" onEscapeKeyDown={event => event.stopPropagation()}>
                <input placeholder="搜索字体" aria-label="搜索字体" value={query} onChange={event => setQuery(event.target.value)} />
                <div className="ve-font-options" role="listbox" aria-label="字体选项">{fontFamilies.filter(name => name.toLowerCase().includes(query.toLowerCase())).map(name => <Popover.Close key={name} style={{ fontFamily: fontStack(name) }} aria-pressed={name === style.fontFamily} onClick={() => change({ fontFamily: name })}>{name}</Popover.Close>)}</div>
            </Popover.Content></Popover.Portal>
        </Popover.Root>
        <SizePicker value={style.fontSize} onSave={fontSize => change({ fontSize })} />
        <div className="ve-divider" />
        {([['bold', '粗体', Bold], ['italic', '斜体', Italic], ['underline', '下划线', Underline]] as const).map(([key, label, Icon]) => <ToolButton key={key} label={label} aria-pressed={style[key]} onClick={() => change({ [key]: !style[key] })}><Icon size={15} /></ToolButton>)}
        <div className="ve-divider" />
        {([['left', '左对齐', AlignLeft], ['center', '居中', AlignCenter], ['right', '右对齐', AlignRight]] as const).map(([align, label, Icon]) => <ToolButton key={align} label={label} aria-pressed={style.align === align} onClick={() => change({ align })}><Icon size={15} /></ToolButton>)}
        <Popover.Root>
            <Popover.Trigger className="ve-button ve-icon" title="字幕样式" aria-label="字幕样式"><Palette size={16} /></Popover.Trigger>
            <Popover.Portal><Popover.Content className="ve-text-menu" sideOffset={8} onEscapeKeyDown={event => event.stopPropagation()}>
                {([['color', '文字颜色'], ['stroke', '描边颜色']] as const).map(([key, label]) => <label key={key}>{label}<input type="color" key={style[key]} defaultValue={style[key]} onBlur={event => { if (event.target.value !== style[key]) change({ [key]: event.target.value }); }} /></label>)}
                <label>描边宽度<NumberField label="描边宽度" value={style.strokeWidth} onSave={strokeWidth => change({ strokeWidth })} /></label>
                <label>作为字幕导出<input type="checkbox" checked={clip.subtitle} onChange={event => commit({ subtitle: event.target.checked })} /></label>
            </Popover.Content></Popover.Portal>
        </Popover.Root>
        <div className="ve-divider" />
        <button className="ve-button" onClick={() => session.commit(applyTextStyle(session.getSnapshot().timeline, clip.id))}>应用到所有文字</button>
    </div>;
}

export function PreviewText({ clip, width, height, scale, stageWidth }: { clip: TextClip; width: number; height: number; scale: number; stageWidth: number }) {
    const { session } = useEditor();
    const active = useTransport(state => state.selected === clip.id && !state.playing && !state.busy);
    const [draft, setDraft] = useState<string | null>(null);
    const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
    const cancel = useRef(false);
    const context = useMemo(() => document.createElement("canvas").getContext("2d")!, []);
    const box = useMemo(() => layoutText(context, { ...clip, text: draft ?? clip.text, style: { ...clip.style, ...drag } }, width, height), [context, clip, draft, drag, width, height]);
    const left = box.left * scale;
    const top = box.top * scale;
    const factor = scale * box.fit;
    const toolbarWidth = Math.min(540, stageWidth);
    const margin = (width * scale - stageWidth) / 2;
    const toolbarLeft = Math.max(margin, Math.min(margin + stageWidth - toolbarWidth, left + (box.boxWidth * factor - toolbarWidth) / 2));
    const select = () => session.setTransport({ selected: clip.id, playing: false });
    function begin(event: PointerEvent<HTMLDivElement>) {
        event.stopPropagation();
        if (draft !== null || event.button !== 0 || session.getTransport().busy) return;
        const element = event.currentTarget;
        element.focus({ preventScroll: true });
        select();
        const frame = element.parentElement!.getBoundingClientRect();
        let position: typeof drag = null;
        let dragging = false;
        element.onpointermove = move => {
            const distance = Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY);
            if (!dragging && distance < 5) return;
            if (!dragging) {
                dragging = true;
                event.preventDefault();
                element.setPointerCapture(event.pointerId);
            }
            const dx = (move.clientX - event.clientX) / frame.width;
            const dy = (move.clientY - event.clientY) / frame.height;
            const x = Math.max(0, Math.min(width - box.boxWidth * box.fit, box.left + dx * width));
            const y = Math.max(0, Math.min(height - box.boxHeight * box.fit, box.top + dy * height));
            position = { x: (x + box.anchor * box.fit) / width, y: (y + box.boxHeight * box.fit / 2) / height };
            setDrag(position);
        };
        element.onpointercancel = element.onpointerup = end => {
            element.onpointermove = element.onpointerup = element.onpointercancel = null;
            setDrag(null);
            if (dragging && position && end.type === "pointerup" && !session.signal.aborted) session.commit(editText(session.getSnapshot().timeline, clip.id, { style: position }));
        };
    }
    function edit() {
        if (session.getTransport().busy || draft !== null) return;
        select();
        cancel.current = false;
        setDraft(clip.text);
    }
    return <>
        <div className="ve-text-box" tabIndex={0} aria-label={`编辑文字 ${clip.text}`} data-active={active} onPointerDown={begin}
            onDoubleClick={event => { event.stopPropagation(); edit(); }} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); edit(); } }}
            style={{ left, top, width: box.boxWidth * factor, height: box.boxHeight * factor }}>
            <div style={{ width: box.boxWidth, height: box.boxHeight, transformOrigin: "top left", transform: `scale(${factor})`, font: box.font, lineHeight: `${box.lineHeight}px`, color: clip.style.color, WebkitTextStroke: `${box.stroke}px ${clip.style.stroke}`, paintOrder: "stroke fill" }}>
                {draft === null ? box.lines.map((line, index) => <span key={index} style={{ position: "absolute", left: line.x, top: line.y, whiteSpace: "pre", width: line.width, height: box.lineHeight, boxShadow: clip.style.underline ? `inset 0 -${box.underline}px currentColor` : undefined }}>{line.text}</span>) :
                    <textarea autoFocus aria-label="编辑文字内容" value={draft} onFocus={event => event.currentTarget.select()} onChange={event => setDraft(event.target.value)}
                        style={{ font: "inherit", lineHeight: "inherit", background: "transparent", color: "inherit", textAlign: clip.style.align, padding: `${box.stroke / 2}px ${box.padding}px`, border: 0, textDecoration: clip.style.underline ? "underline" : "none" }}
                        onBlur={event => {
                            const text = event.currentTarget.value;
                            if (!cancel.current && text !== clip.text && !session.signal.aborted) session.commit(editText(session.getSnapshot().timeline, clip.id, { text }));
                            setDraft(null);
                        }} onKeyDown={event => {
                            event.stopPropagation();
                            if (event.nativeEvent.isComposing) return;
                            if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
                                event.preventDefault();
                                cancel.current = event.key === "Escape";
                                event.currentTarget.blur();
                            }
                        }} />}
            </div>
        </div>
        {active && !drag && <TextTools clip={clip} position={{ left: toolbarLeft, width: toolbarWidth, top: top >= 56 ? top - 52 : Math.min(height * scale - 44, top + box.boxHeight * factor + 10) }} />}
    </>;
}
