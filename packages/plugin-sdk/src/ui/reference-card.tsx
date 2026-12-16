import { HoverCard } from "radix-ui";
import { X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

export function ReferenceCard({ title, children, preview, action, onRemove, disabled, style }: {
    title: string;
    children: ReactNode;
    preview(signal: AbortSignal): ReactNode;
    action?: ReactNode;
    onRemove?: () => void;
    disabled?: boolean;
    style?: CSSProperties;
}) {
    const trigger = useRef<HTMLDivElement>(null);
    const [popover, setPopover] = useState<AbortController | null>(null);
    useEffect(() => () => popover?.abort(), [popover]);
    return <HoverCard.Root openDelay={150} closeDelay={100} open={Boolean(popover)} onOpenChange={open => {
        if (open) setPopover(current => current ?? new AbortController());
        else { popover?.abort(); setPopover(null); }
    }}>
        <HoverCard.Trigger asChild><div ref={trigger} tabIndex={0} aria-label={title}
            className="group/reference relative grid size-12 shrink-0 place-items-center rounded-xl border border-border" style={style}>
            <span className="grid size-full place-items-center overflow-hidden rounded-[inherit]">{children}</span>
            {onRemove && <button type="button" disabled={disabled} aria-label={`排除参考素材：${title}`} title="排除这项参考素材"
                className="pointer-events-none absolute right-0 top-0 z-10 grid size-5 place-items-center rounded-full border border-border bg-popover text-popover-foreground opacity-0 transition-opacity group-hover/reference:pointer-events-auto group-hover/reference:opacity-100 group-focus-within/reference:pointer-events-auto group-focus-within/reference:opacity-100 disabled:text-muted-foreground"
                onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => {
                    event.preventDefault();
                    event.stopPropagation();
                    popover?.abort();
                    setPopover(null);
                    onRemove();
                }}><X className="size-3" aria-hidden /></button>}
            {action}
        </div></HoverCard.Trigger>
        <HoverCard.Portal container={trigger.current?.closest<HTMLElement>('[role="dialog"]')}>
            <HoverCard.Content side="top" align="start" sideOffset={6} collisionPadding={8} data-canvas-shortcuts-ignore data-canvas-no-zoom
                className="workbench-dialog pointer-events-auto z-[1200] max-w-[calc(100vw-16px)] rounded-lg bg-(--workbench-elevated-panel) p-3 text-(--workbench-elevated-text)"
                onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
                onDoubleClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
                {popover && preview(popover.signal)}
            </HoverCard.Content>
        </HoverCard.Portal>
    </HoverCard.Root>;
}
