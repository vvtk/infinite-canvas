import type { LucideIcon } from "lucide-react";

export const mb = (value: number) => `${(value / 1_000_000).toFixed(1)} MB`;

export function ProgressButton({ icon: Icon, title, label, onClick }: { icon: LucideIcon; title: string; label: string; onClick: () => void }) {
    return <button type="button" onClick={onClick} title={title} aria-label={`${title}，${label}`} aria-haspopup="dialog"
        className="flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs tabular-nums hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring [-webkit-app-region:no-drag]">
        <Icon className="size-3.5 shrink-0" /><span className="truncate @max-[340px]:hidden">{label}</span>
    </button>;
}

export function ProgressBar({ label, percent }: { label: string; percent?: number }) {
    return <div className="flex items-center gap-3">
        <div role="progressbar" aria-label={label} aria-valuenow={percent} className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
            {percent == null ? <div className="h-full animate-pulse bg-primary/30 motion-reduce:animate-none" />
                : <div className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${percent}%` }} />}
        </div>
        {percent != null && <span className="text-right font-medium">{percent}%</span>}
    </div>;
}
