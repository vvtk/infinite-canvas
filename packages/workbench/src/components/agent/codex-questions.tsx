import type { CanvasTheme } from "@infinite-canvas/plugin-sdk";
import type { CodexQuestion } from "@infinite-canvas/shared/agent-runtime";
import { ArrowRight, ChevronLeft, ChevronRight, CircleHelp, ListChecks, Mic, Pencil, Square, X } from "lucide-react";
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { isImeComposing, isPlainEnterKey } from "@workbench/lib/keyboard-event";

export type QuestionDraft = { index: number; choices: { answer?: string | null; text?: string; highlight?: number; selected?: number }[] };
export type PendingQuestionState = QuestionDraft & {
    id: string; questions: CodexQuestion[]; source?: string; submitting?: boolean; error?: string;
    change(draft: QuestionDraft, submit?: boolean): void;
};

export function QuestionWaiting({ source, stop }: { source?: string; stop(): void }) {
    return <div role="status" className="space-y-5 py-2 text-[17px] leading-7 opacity-40">
        <div className="flex items-center gap-2"><CircleHelp size={17} />正在询问问题{source && ` · ${source}`}</div>
        <div className="flex items-center gap-2"><ListChecks size={17} />正在等待你的回答
            <button type="button" aria-label="停止任务" title="停止任务" className="ml-auto grid size-7 place-items-center rounded-full hover:bg-current/10" onClick={stop}><Square size={14} /></button>
        </div>
    </div>;
}

export function CodexQuestions({ pending, theme }: { pending: PendingQuestionState; theme?: CanvasTheme }) {
    const { id, questions, index, choices, submitting, change } = pending;
    const current = questions[index];
    const { text = "", highlight = 0 } = choices[index];
    const options = current.options ?? [];
    const muted = theme?.node.muted ?? "color-mix(in srgb, currentColor 52%, transparent)";
    const borderColor = theme?.node.stroke ?? "color-mix(in srgb, currentColor 8%, transparent)";
    const ref = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    useLayoutEffect(() => {
        const box = ref.current!;
        if (!submitting && !box.closest('[inert], [aria-hidden="true"]') && box.getClientRects().length) {
            (options.length ? box : input.current)?.focus({ preventScroll: true });
        }
    }, [id, index, options.length, submitting]);
    const list = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (list.current) list.current.scrollTop = 0;
    }, [id, index]);
    function page(next: number) {
        if (next >= 0 && next < questions.length) change({ index: next, choices });
    }
    function edit(patch: QuestionDraft["choices"][number]) {
        const updated = choices.slice();
        updated[index] = { ...choices[index], ...patch };
        if (patch.answer === undefined) return change({ index, choices: updated });
        const next = index + 1 < questions.length ? index + 1 : updated.findIndex(c => c.answer === undefined);
        change({ index: next < 0 ? index : next, choices: updated }, next < 0);
    }
    const close = () => change({ index, choices: choices.map(c => ({ ...c, answer: c.answer ?? null })) }, true);
    const custom = () => { if (text.trim()) edit({ answer: text, selected: undefined }); };
    const select = (i: number) => edit({ answer: options[i].label, highlight: i, selected: i });
    function keyboard(e: KeyboardEvent<HTMLDivElement>) {
        e.stopPropagation();
        if (isImeComposing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
        const key = e.key;
        if (key === "Escape") { e.preventDefault(); if (!submitting && !e.repeat) close(); return; }
        if (submitting || e.repeat && isPlainEnterKey(e)) { e.preventDefault(); return; }
        if (e.target === input.current) {
            if (isPlainEnterKey(e)) { e.preventDefault(); custom(); }
            return;
        }
        if (key === "ArrowLeft" || key === "ArrowRight") page(index + (key === "ArrowRight" ? 1 : -1));
        else if (options.length && (key === "ArrowDown" || key === "ArrowUp")) {
            ref.current?.focus({ preventScroll: true });
            const next = (highlight + (key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
            edit({ highlight: next });
            list.current?.querySelectorAll("[data-option]")[next]?.scrollIntoView({ block: "nearest" });
        } else if (/^[1-9]$/.test(key) && options[Number(key) - 1]) { if (!e.repeat) select(Number(key) - 1); }
        else if (isPlainEnterKey(e) && options.length && e.target === ref.current) select(highlight);
        else return;
        e.preventDefault();
    }
    const icon = "grid size-8 shrink-0 place-items-center rounded-full hover:bg-current/5 disabled:opacity-40";
    return <div ref={ref} tabIndex={-1} role="group" aria-label="回答问题" aria-busy={!!submitting} data-canvas-shortcuts-ignore data-canvas-no-zoom
        className="pointer-events-auto flex max-h-[60dvh] min-h-0 w-full flex-col rounded-[24px] border bg-popover p-2.5 text-left text-base font-normal leading-6 text-popover-foreground outline-none"
        style={{ borderColor, background: theme?.node.panel, color: theme?.node.text }} onKeyDown={keyboard}
        onWheel={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onPaste={e => e.stopPropagation()}>
        <div ref={list} className="thin-scrollbar min-h-0 overflow-y-auto overscroll-contain">
            <div className="mb-[17px] flex flex-wrap items-start justify-between gap-1 pt-2 pl-2.5 pr-1">
                <div aria-live="polite" className="min-w-0 flex-[1_1_10rem] py-1 text-[17px] font-medium wrap-anywhere">{current.question}</div>
                <div className="ml-auto flex items-center text-sm" style={{ color: muted }}>
                    {questions.length > 1 && <>
                        <button type="button" className={icon} aria-label="上一题" disabled={submitting || !index} onClick={() => page(index - 1)}><ChevronLeft size={16} /></button>
                        <span className="mx-1 tabular-nums">{index + 1} of {questions.length}</span>
                        <button type="button" className={icon} aria-label="下一题" disabled={submitting || index === questions.length - 1} onClick={() => page(index + 1)}><ChevronRight size={16} /></button>
                    </>}
                    <button type="button" className={icon} aria-label="关闭并跳过未回答的问题" disabled={submitting} onClick={close}><X size={16} /></button>
                </div>
            </div>
            {options.map(({ label, description }, i) => <button key={i} type="button" disabled={submitting} data-option aria-pressed={choices[index].selected === i}
                className="mt-1 flex w-full items-start gap-2.5 rounded-2xl px-2.5 py-2 text-left" onMouseMove={() => { if (highlight !== i) edit({ highlight: i }); }}
                style={{ background: highlight === i ? theme?.toolbar.activeBg ?? "color-mix(in srgb, currentColor 5%, transparent)" : undefined }}
                onFocus={() => { if (i !== highlight) edit({ highlight: i }); }} onClick={() => select(i)}>
                <span className="grid size-6 shrink-0 place-items-center rounded-md border bg-current/5 text-sm" style={{ borderColor, color: muted }}>{i + 1}</span>
                <span className="min-w-0 flex-1 wrap-anywhere">{label}{description && <span className="block text-[15px]" style={{ color: muted }}>{description}</span>}</span>
                <ArrowRight className="shrink-0 self-center" size={20} style={{ color: muted, visibility: highlight === i ? "visible" : "hidden" }} />
            </button>)}
        </div>
        {pending.error && <div role="alert" className="px-3 text-sm text-destructive">{pending.error}</div>}
        <div className="mt-2 flex shrink-0 items-center gap-3 px-2.5 py-1.5">
            <label className="flex min-w-0 flex-1 items-center gap-3 pl-1"><Pencil size={16} className="shrink-0" style={{ color: muted }} />
                <input ref={input} key={index} aria-label="自定义回答" autoComplete="off" type={current.isSecret ? "password" : "text"} disabled={submitting}
                    className="min-w-0 flex-1 bg-transparent text-[17px] placeholder:text-current/30 focus:outline-none" value={text}
                    placeholder={options.length ? "否，并告诉 Agent 应该如何做得不同" : "请输入回答"} onChange={e => edit({ text: e.target.value })} />
            </label>
            {text.trim() ? <button type="button" className={icon} aria-label="发送回答" disabled={submitting} onClick={custom}><ArrowRight size={18} /></button>
                : <button type="button" disabled aria-label="语音输入暂不可用" className="grid size-8 place-items-center"><Mic size={18} /></button>}
            <button type="button" disabled={submitting} className="h-9 shrink-0 rounded-full border px-2.5 hover:bg-current/5" style={{ borderColor }} onClick={() => edit({ answer: null, selected: undefined })}>跳过</button>
        </div>
    </div>;
}
