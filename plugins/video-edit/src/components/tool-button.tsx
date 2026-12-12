import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Tooltip } from "radix-ui";
import type { ComponentProps } from "react";

export function ToolButton({ label, children, className = "", ...props }: ComponentProps<typeof Button> & { label: string }) {
    return <Tooltip.Provider delayDuration={300}><Tooltip.Root><Tooltip.Trigger asChild>
        <Button variant="ghost" type="button" {...props} aria-label={label} className={`ve-button ve-icon ${className}`}>{children}</Button>
    </Tooltip.Trigger><Tooltip.Portal><Tooltip.Content sideOffset={6} className="z-[100] rounded bg-popover px-2 py-1 text-xs text-popover-foreground shadow">{label}</Tooltip.Content></Tooltip.Portal></Tooltip.Root></Tooltip.Provider>;
}
