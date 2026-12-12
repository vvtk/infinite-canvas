import { useState } from "react";
import { DropdownMenu } from "radix-ui";
import { BetweenHorizontalStart, Camera, ChevronDown, Film, GalleryHorizontalEnd } from "lucide-react";
import type { PluginMenuItemContentProps } from "@infinite-canvas/plugin-sdk";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { hostActions } from "@workbench/lib/canvas/host-actions";

export function VideoCaptureMenu({ ctx, target, theme }: PluginMenuItemContentProps) {
    const [open, setOpen] = useState(false);
    if (target.location !== "canvas.nodeToolbar") return null;
    const capture = (position: "first" | "last" | "capture") => {
        ctx.scope.signal.throwIfAborted();
        const input = { nodeId: target.nodeId };
        const action = position === "capture" ? hostActions.nodeOpenVideoTool({ ...input, mode: "capture" }) : hostActions.nodeCaptureVideoFrame({ ...input, position });
        void action.catch(error => {
            if (!ctx.scope.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
        });
    };
    return <DropdownMenu.Root open={open} onOpenChange={setOpen}>
        <DropdownMenu.Trigger asChild>
            <button type="button" data-video-capture-menu={target.nodeId} className="mx-1 inline-flex h-9 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 text-[15px] hover:bg-black/5 dark:hover:bg-white/10" aria-label="截取帧" style={{ background: open ? theme.toolbar.activeBg : undefined }}>
                <Camera className="size-4" /><span>截取帧</span><ChevronDown className="size-3" />
            </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
            <DropdownMenu.Content sideOffset={8} align="center" className="z-[1100] min-w-[150px] rounded-xl bg-popover p-1.5 text-popover-foreground shadow-lg outline-none" data-canvas-no-zoom data-canvas-shortcuts-ignore onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
                {([["first", "首帧", BetweenHorizontalStart], ["last", "尾帧", GalleryHorizontalEnd], ["capture", "自定义", Film]] as const).map(([position, label, Icon]) =>
                    <DropdownMenu.Item key={position} className="flex cursor-default items-center gap-3 rounded-lg px-3 py-2.5 text-sm outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground" onSelect={() => capture(position)}>
                        <Icon className="size-4" />{label}
                    </DropdownMenu.Item>)}
            </DropdownMenu.Content>
        </DropdownMenu.Portal>
    </DropdownMenu.Root>;
}
