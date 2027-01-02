import { X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useRef, type KeyboardEventHandler, type ReactNode, type SyntheticEvent } from "react";

const stopCanvasEvent = (event: SyntheticEvent) => event.stopPropagation();
const isolatedEvents = { onPointerDown: stopCanvasEvent, onPointerMove: stopCanvasEvent, onPointerUp: stopCanvasEvent, onMouseDown: stopCanvasEvent, onMouseMove: stopCanvasEvent, onMouseUp: stopCanvasEvent, onClick: stopCanvasEvent, onDoubleClick: stopCanvasEvent, onWheel: stopCanvasEvent, onContextMenu: stopCanvasEvent };

type CanvasDialogProps = {
    title: string;
    open: boolean;
    onClose: () => void;
    onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
    closeOnOverlayClick?: boolean;
    description?: string;
    width?: number;
    top?: boolean;
    hideTitle?: boolean;
    closeDisabled?: boolean;
    zIndex?: number;
    children: ReactNode;
};

export function CanvasDialog({ title, open, onClose, onKeyDown, closeOnOverlayClick, description, width, top, hideTitle, closeDisabled, zIndex = 1000, children }: CanvasDialogProps) {
    const content = useRef<HTMLDivElement>(null);
    const opener = useRef<HTMLElement | null>(null);
    const parentDialog = useRef<HTMLElement | null>(null);
    return <Dialog.Root open={open} onOpenChange={next => { if (!next && !closeDisabled) onClose(); }}>
        <Dialog.Portal>
            <Dialog.Overlay {...isolatedEvents} data-canvas-no-zoom data-canvas-shortcuts-ignore style={{ zIndex }} className="fixed inset-0 bg-black/45"
                onClick={event => { event.stopPropagation(); if (closeOnOverlayClick && !closeDisabled) onClose(); }} />
            <Dialog.Content {...isolatedEvents} data-canvas-no-zoom ref={content} role={description ? "alertdialog" : "dialog"} aria-modal="true" data-canvas-shortcuts-ignore onKeyDown={onKeyDown}
                {...(!description && { "aria-describedby": undefined })}
                style={{ width, zIndex }}
                className={`workbench-dialog fixed inset-x-0 z-[1000] mx-auto h-fit max-h-[calc(100dvh_-_16px)] max-w-[calc(100vw_-_16px)] overflow-auto rounded-lg bg-(--workbench-elevated-panel) px-6 py-5 text-(--workbench-elevated-text) outline-none ${top ? "top-[min(100px,5dvh)] sm:top-[min(100px,10dvh)]" : "inset-y-0 my-auto"} ${width ? "" : description ? "w-[520px]" : "w-max"}`}
                onOpenAutoFocus={event => {
                    opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
                    parentDialog.current = opener.current?.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]') ?? [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')].filter(element => element !== content.current).at(-1) ?? null;
                    const cancel = event.currentTarget instanceof HTMLElement && event.currentTarget.querySelector<HTMLElement>("[data-cancel]");
                    if (cancel) { event.preventDefault(); cancel.focus(); }
                }}
                onCloseAutoFocus={event => { event.preventDefault(); const target = opener.current?.isConnected ? opener.current : parentDialog.current; if (target?.isConnected) target.focus({ preventScroll: true }); }}
                onInteractOutside={event => { if (closeDisabled) event.preventDefault(); }}
                onEscapeKeyDown={event => {
                    if (closeDisabled || content.current?.querySelector(".workbench-image-preview, [data-canvas-resource-mention-menu]")) event.preventDefault();
                    else event.stopPropagation();
                }}>
                <Dialog.Title className={hideTitle ? "sr-only" : "mb-2 pr-7 text-base font-semibold"}>{title}</Dialog.Title>
                <Dialog.Close aria-label="关闭" disabled={closeDisabled} className="absolute right-3 top-3 grid size-8 place-items-center rounded text-current/60 hover:bg-muted"><X className="size-4" /></Dialog.Close>
                {description && <Dialog.Description className="text-sm opacity-60">{description}</Dialog.Description>}
                {children}
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>;
}
