import type { ReactNode } from "react";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { useCanvasPreferencesStore } from "@workbench/stores/use-canvas-preferences-store";

export function CanvasNodeBatchFrame({ batchCount, expanded, packCount = 0, image = false, children }: { batchCount: number; expanded: boolean; packCount?: number; image?: boolean; children: ReactNode }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const hideBackground = useCanvasPreferencesStore((state) => image && state.hideImageBackground);
    const count = packCount || batchCount;
    return <div className="group/batch relative h-full w-full overflow-visible rounded-[inherit]">
        {count > 1 && !hideBackground ? <div className="pointer-events-none absolute inset-0 overflow-visible rounded-[inherit]">
            {Array.from({ length: Math.min(count - 1, image ? 2 : 3) }).map((_, index) => <div
                key={index}
                className={`absolute rounded-[inherit] border shadow-[0_10px_24px_rgba(68,64,60,.12)] ${image ? "" : "transition-all duration-300 group-hover/batch:translate-x-1"}`}
                style={{ inset: 0, background: `linear-gradient(135deg, ${theme.node.panel}, ${theme.node.fill})`, borderColor: theme.node.stroke, opacity: expanded && !packCount ? 0 : 1, transform: packCount ? `translate(${8 + index * 6}px, ${8 + index * 6}px)` : `translate(${10 + index * 6}px, ${4 + index * 3}px) rotate(${1.5 + index}deg)`, zIndex: -index - 1 }}
            />)}
        </div> : null}
        {children}
    </div>;
}
