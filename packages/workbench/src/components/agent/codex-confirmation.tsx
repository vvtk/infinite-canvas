import { ArrowRight, Mic, Pencil, Square, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { CanvasTheme } from "@infinite-canvas/plugin-sdk";
import { MessageResponse } from "@workbench/components/ai-elements/message";
import { generationLevelLabels } from "@workbench/constant/labels";
import { isImeComposing, isPlainEnterKey } from "@workbench/lib/keyboard-event";
import type { PlanApprovalState, ProposalDecision } from "@workbench/stores/use-agent-runs";

export function positionComposerPopup(box: HTMLElement, anchor: HTMLElement, confirmation = false) {
    const minHeight = confirmation ? 400 : 3 * 36 + 12;
    const r = anchor.getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const bottom = top + (viewport?.height ?? window.innerHeight);
    const above = r.top - top - 18, below = bottom - r.bottom - 18;
    const up = above >= minHeight || above >= below;
    const width = Math.min(r.width, document.documentElement.clientWidth - 16);
    const style = box.style;
    style.width = `${width}px`;
    style.left = `${Math.max(8, Math.min(r.left, document.documentElement.clientWidth - width - 8))}px`;
    const space = up ? above : below;
    style.maxHeight = `${Math.max(0, Math.min(400, confirmation ? bottom - top - 16 : space))}px`;
    // An expanded editor may leave less room than the confirmation controls need.
    const overlap = confirmation && space < minHeight ? Math.max(0, box.offsetHeight - space) : 0;
    style.top = up ? "auto" : `${r.bottom + 10 - overlap}px`;
    style.bottom = up ? `${window.innerHeight - r.top + 10 - overlap}px` : "auto";
}

export function CodexConfirmation({ pending, theme, floating = false }: { pending: PlanApprovalState; theme?: CanvasTheme; floating?: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    const [feedback, setFeedback] = useState("");
    const plan = pending.mode === "plan";
    const title = plan ? "实施此计划？" : "确认此目标？";
    const hint = "否，并告诉 Agent 应该如何修改";
    const muted = theme?.node.muted ?? "var(--muted-foreground)";
    const borderColor = theme?.node.stroke ?? "color-mix(in srgb, currentColor 9%, transparent)";
    const decide = (decision: ProposalDecision) => {
        const parent = ref.current?.closest("[data-agent-conversation]") ?? ref.current?.parentElement;
        pending.decide(decision);
        requestAnimationFrame(() => {
            if (document.activeElement === document.body) parent?.querySelector<HTMLElement>('textarea, [role="textbox"]')?.focus({ preventScroll: true });
        });
    };
    useLayoutEffect(() => {
        const box = ref.current!;
        const parent = box.parentElement!;
        const anchor = parent.closest<HTMLElement>("[data-agent-composer]") ?? parent.querySelector<HTMLElement>("[data-agent-composer]") ?? parent;
        let frame = 0;
        const position = () => {
            // Inactive node editors stay mounted in inert dialogs for background tasks.
            if (anchor.closest('[inert], [aria-hidden="true"]') || !anchor.getClientRects().length) {
                if (box.matches(":popover-open")) box.hidePopover();
            } else {
                if (!box.matches(":popover-open")) box.showPopover();
                positionComposerPopup(box, anchor, true);
            }
            frame = requestAnimationFrame(position);
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || isImeComposing(event) || box.closest('[inert], [aria-hidden="true"]')) return;
            if (floating && !box.matches(":popover-open")) return;
            const active = document.activeElement;
            if (active !== document.body && !parent.contains(active) && !anchor.contains(active) && (floating || !active?.closest("[data-codex-proposal]"))) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            decide({ action: "close" });
        };
        if (floating) position();
        window.addEventListener("keydown", escape, true);
        return () => { cancelAnimationFrame(frame); window.removeEventListener("keydown", escape, true); };
    }, [pending, floating]);
    const revise = () => { if (feedback.trim()) decide({ action: "revise", text: feedback.trim() }); };
    return <div ref={ref} popover={floating ? "manual" : undefined} role="dialog" aria-label={title} data-canvas-shortcuts-ignore data-canvas-no-zoom
        className={`pointer-events-auto m-0 overflow-y-auto overscroll-contain border-0 bg-transparent p-0 text-[15px] font-normal leading-5 text-popover-foreground ${floating ? "fixed inset-auto z-[1499]" : "thin-scrollbar max-h-[50dvh]"}`}
        style={{ color: theme?.node.text }} onKeyDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
        onWheel={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onPaste={e => e.stopPropagation()}>
        {floating && <div tabIndex={0} aria-label={plan ? "计划草案" : "目标草案"}
            className="thin-scrollbar mb-3 max-h-40 overflow-y-auto overscroll-contain rounded-xl border bg-popover px-5 py-3 leading-6 whitespace-pre-wrap wrap-anywhere"
            style={{ borderColor, background: theme?.node.panel }}>
            <MessageResponse className="agent-streamdown whitespace-normal" skipHtml controls={false} disallowedElements={["img", "a"]} unwrapDisallowed>{pending.text}</MessageResponse>
        </div>}
        <div className="rounded-[24px] border bg-popover p-2.5" style={{ borderColor, background: theme?.node.panel }}>
            <div className="mb-4 flex items-center justify-between pl-2.5 pt-2 text-[17px] font-medium">
                {title}
                <button type="button" aria-label="关闭" className="grid size-8 place-items-center rounded-full hover:bg-current/5" style={{ color: muted }} onClick={() => decide({ action: "close" })}><X size={16} /></button>
            </div>
            {pending.single && <p className="mb-3 px-2.5 text-sm" style={{ color: muted }}>当前 Codex 环境仅支持按目标执行一轮，完成后需要手动继续。</p>}
            <button type="button" className="flex min-h-10 w-full items-center gap-2.5 rounded-2xl px-2.5 text-left" style={{ background: theme?.toolbar.activeBg ?? "color-mix(in srgb, currentColor 5%, transparent)" }} onClick={() => decide({ action: "accept" })}>
                <Square className="size-6 shrink-0 scale-125 fill-current/20 opacity-15" strokeWidth={0.8} />
                {plan ? "是，实施此计划" : "是，采用此目标"}<ArrowRight className="ml-auto size-5 shrink-0" style={{ color: muted }} />
            </button>
            <div className="mt-2.5 flex flex-wrap items-center gap-2 px-2.5 py-[5px]">
                <label className="flex min-w-0 flex-[1_1_13rem] items-center gap-3 pl-1">
                    <Pencil className="size-4 shrink-0" style={{ color: muted }} />
                    <input aria-label={hint} className="min-w-0 flex-1 bg-transparent placeholder:text-current/30 focus:outline-none" placeholder={hint} value={feedback}
                        onChange={e => setFeedback(e.target.value)} onKeyDown={e => { if (isPlainEnterKey(e)) { e.preventDefault(); revise(); } }} />
                </label>
                <div className="ml-auto flex items-center gap-3">
                    {feedback.trim() ? <button type="button" className="grid size-8 place-items-center rounded-full hover:bg-current/5" aria-label="发送修改意见" onClick={revise}><ArrowRight size={18} /></button>
                        : <button type="button" disabled aria-label="语音输入暂不可用" className="grid size-8 place-items-center"><Mic size={18} /></button>}
                    <button type="button" className="h-9 rounded-full border px-2.5 hover:bg-current/5" style={{ borderColor }} onClick={() => decide({ action: "skip" })}>跳过</button>
                </div>
            </div>
        </div>
        <div className="flex items-center gap-1.5 px-5 pt-2 text-sm" style={{ textShadow: `0 0 5px ${theme?.node.panel ?? "var(--background)"}` }}><span className="truncate">{pending.model}</span><span className="shrink-0" style={{ color: muted }}>{generationLevelLabels[pending.effort ?? "auto"]}</span></div>
    </div>;
}
