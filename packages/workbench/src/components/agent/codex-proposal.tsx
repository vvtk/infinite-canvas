import { Copy, Download, Lightbulb, Maximize2, Target } from "lucide-react";
import { saveAs } from "file-saver";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import type { CanvasTheme } from "@infinite-canvas/plugin-sdk";
import { useCopyText } from "@workbench/hooks/use-copy-text";
import { MessageResponse } from "@workbench/components/ai-elements/message";

export function CodexProposal({ mode, text, theme }: { mode: "plan" | "goal"; text: string; theme?: CanvasTheme }) {
    const copy = useCopyText();
    const label = mode === "plan" ? "计划" : "目标";
    const Icon = mode === "plan" ? Lightbulb : Target;
    const style = { color: theme?.node.text, background: theme?.node.panel, borderColor: theme?.node.stroke };
    const content = <MessageResponse className="agent-streamdown !h-auto whitespace-normal leading-7 [&_h1]:text-2xl [&_h2]:text-xl"
        skipHtml controls={false} disallowedElements={["img", "a"]} unwrapDisallowed>{text}</MessageResponse>;
    return <Dialog>
        <article data-codex-proposal aria-label={`${label}草案`} className="w-full min-w-0 rounded-xl border bg-card" style={style}>
            <div className="flex items-center gap-2 px-3.5 pt-2.5 pb-4 text-sm text-muted-foreground" style={{ color: theme?.node.muted }}>
                <Icon size={18} />{label}
                <div className="ml-auto flex items-center gap-0.5">
                    <Button variant="ghost" size="icon-sm" title={`下载${label}`} aria-label={`下载${label}`} onClick={() => saveAs(new Blob([text], { type: "text/markdown;charset=utf-8" }), `${label}.md`)}><Download /></Button>
                    <Button variant="ghost" size="icon-sm" title={`复制${label}`} aria-label={`复制${label}`} onClick={() => void copy(text)}><Copy /></Button>
                    <DialogTrigger asChild><Button variant="ghost" size="icon-sm" title={`全屏查看${label}`} aria-label={`全屏查看${label}`}><Maximize2 /></Button></DialogTrigger>
                </div>
            </div>
            <div className="max-h-48 overflow-hidden px-5 pb-8 [mask-image:linear-gradient(to_bottom,black_calc(100%-2rem),transparent)]">{content}</div>
        </article>
        <DialogContent aria-describedby={undefined} data-canvas-shortcuts-ignore data-canvas-no-zoom style={style}
            className="top-[var(--workbench-titlebar-height,0px)] left-0 flex h-[calc(100dvh-var(--workbench-titlebar-height,0px))] max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 p-0 sm:max-w-none">
            <DialogTitle className="flex h-16 shrink-0 items-center gap-2 border-b px-6"><Icon size={18} />{label}</DialogTitle>
            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain" tabIndex={0}>
                <div className="mx-auto max-w-[1000px] px-5 py-8 sm:px-10">{content}</div>
            </div>
        </DialogContent>
    </Dialog>;
}
