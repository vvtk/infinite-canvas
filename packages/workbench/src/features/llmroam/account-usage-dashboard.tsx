import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Activity, ChartNoAxesColumn, Droplets, TrendingUp } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import type { AccountUsage, AccountUsageBucket, AccountUsagePeriod } from "../../../../../shared/account-usage";
import { loginAccount } from "./session";

const numbers = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const hourLabel = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dayLabel = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric" });
const fullDayLabel = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "long", day: "numeric" });

export const panelClass = "min-w-0 rounded-xl border border-border bg-card p-3.5 text-card-foreground";

export function formatAccountAmount(value: number | null | undefined) {
    if (value == null) return "—";
    if (value > 0 && value < 0.01) return "< 0.01";
    return numbers.format(value);
}

function UsageMetric({ label, value, icon, unit, series, seriesLabel }: {
    label: string;
    value?: number | null;
    icon: ReactNode;
    unit?: string;
    series?: number[];
    seriesLabel?: string;
}) {
    const max = series ? Math.max(...series) : 0;
    const curve = max > 0 && series && series.length > 1 ? series.map((point, index) => [index * 100 / (series.length - 1), 91 - point / max * 84]) : null;
    const stroke = curve && [...curve.map(([x, y]) => `${x}% ${y}%`), ...curve.toReversed().map(([x, y]) => `${x}% ${y + 5}%`)].join(",");
    return <section className={panelClass}>
        <h4 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-foreground">{icon}</span>{label}
        </h4>
        <p className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums">{formatAccountAmount(value)}{unit && <span className="ml-1.5 text-xs font-normal text-muted-foreground">{unit}</span>}</p>
        {stroke && <div className="mt-1.5" aria-hidden="true">
            <div className="h-7 border-b border-border"><div className="size-full bg-blue-600 dark:bg-sky-400" style={{ clipPath: `polygon(${stroke})` }} /></div>
            <p className="mt-1 text-[11px] text-muted-foreground">{seriesLabel}</p>
        </div>}
    </section>;
}

function ActivityBars({ buckets, hourly }: { buckets: AccountUsageBucket[]; hourly: boolean }) {
    const descriptionId = useId();
    const [active, setActive] = useState<number>();
    const max = Math.max(...buckets.map(bucket => bucket.points));
    const ceiling = max || 1;
    const last = buckets.length - 1;
    const ticks = [...new Set([0, Math.round(last / 3), Math.round(last * 2 / 3), last])];
    const label = hourly ? hourLabel : dayLabel;
    const bucket = active === undefined ? undefined : buckets[active];
    const activeDate = bucket ? new Date(bucket.timestamp * 1000) : undefined;
    return <div className="space-y-2" tabIndex={0} role="group" aria-label="用量活动柱状图" aria-describedby={descriptionId}
        onFocus={() => setActive(current => current ?? 0)} onBlur={() => setActive(undefined)}
        onPointerLeave={event => { if (event.currentTarget !== document.activeElement) setActive(undefined); }}
        onKeyDown={event => {
            const current = active ?? 0;
            const next = event.key === "ArrowLeft" ? current - 1 : event.key === "ArrowRight" ? current + 1 : event.key === "Home" ? 0 : event.key === "End" ? last : undefined;
            if (next === undefined) return;
            event.preventDefault();
            setActive(Math.min(last, Math.max(0, next)));
        }}>
        <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2" aria-hidden="true">
            <div className="flex flex-col justify-between py-px text-right text-[11px] leading-none tabular-nums text-muted-foreground"><span>{formatAccountAmount(ceiling)}</span><span>{formatAccountAmount(ceiling / 2)}</span><span>0</span></div>
            <div className="relative h-28 border-y border-border">
                <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-border" />
                <div className="absolute inset-0 flex items-end">
                    {buckets.map((point, index) => <div key={point.timestamp} onPointerEnter={() => setActive(index)}
                        className={`relative flex h-full min-w-0 flex-1 items-end justify-center ${index === active ? "bg-blue-500/12" : ""}`}>
                        {point.points > 0 && <div className={`w-[75%] max-w-4 rounded-t-[2px] ${index === active ? "bg-blue-700 dark:bg-sky-300" : "bg-blue-500 dark:bg-sky-500"}`}
                            style={{ height: `${point.points / ceiling * 100}%` }} />}
                    </div>)}
                </div>
            </div>
            <span />
            <div className="mt-1.5 flex justify-between gap-1 text-[11px] tabular-nums text-muted-foreground">
                {ticks.map(index => <span key={index}>{label.format(buckets[index].timestamp * 1000)}</span>)}
            </div>
        </div>
        <p id={descriptionId} className="min-h-4 text-xs text-muted-foreground" aria-live="polite">
            {bucket && activeDate ? `${fullDayLabel.format(activeDate)}${hourly ? ` ${hourLabel.format(activeDate)}` : ""} · ${formatAccountAmount(bucket.points)} 积分 · ${formatAccountAmount(bucket.requests)} 次请求` : "北京时间 · 使用左右方向键查看每个时段"}
        </p>
    </div>;
}

export function AccountUsageDashboard({ period, onPeriodChange, days, usage, usedPoints, requestCount, loading, error, needsScope, onRetry }: {
    period: AccountUsagePeriod;
    onPeriodChange: (period: AccountUsagePeriod) => void;
    days: number;
    usage?: AccountUsage;
    usedPoints?: number;
    requestCount?: number | null;
    loading: boolean;
    error?: string;
    needsScope: boolean;
    onRetry: () => void;
}) {
    const hourly = period === "24h";
    const hourRange = "近 24 小时";
    const dayRange = `近 ${days} 天`;
    const rangeLabel = hourly ? hourRange : dayRange;
    const buckets = error ? undefined : usage?.buckets;
    const hasActivity = buckets?.some(bucket => bucket.points > 0 || bucket.requests > 0);
    return <section data-account-section="usage" tabIndex={-1} className="scroll-mt-4 space-y-3 focus-visible:ring-2 focus-visible:ring-ring">
        <header className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">用量概览</h3>
            <div role="group" aria-label="用量时间范围" className="flex gap-0.5 rounded-lg border border-border p-0.5">
                <Button type="button" size="xs" variant={hourly ? "default" : "ghost"} aria-pressed={hourly} onClick={() => onPeriodChange("24h")}>{hourRange}</Button>
                <Button type="button" size="xs" variant={!hourly ? "default" : "ghost"} aria-pressed={!hourly} onClick={() => onPeriodChange("365d")}>{dayRange}</Button>
            </div>
        </header>
        <div className="grid gap-3 @xl:grid-cols-3">
            <UsageMetric label={`${rangeLabel}消耗`} icon={<Droplets aria-hidden className="size-3.5" />} value={buckets?.reduce((total, bucket) => total + bucket.points, 0)} unit="积分"
                series={buckets?.map(bucket => bucket.points)} seriesLabel="所选时段消耗走势" />
            <UsageMetric label="历史累计消耗" icon={<TrendingUp aria-hidden className="size-3.5" />} value={usedPoints} unit="积分" />
            <UsageMetric label="总请求数" icon={<Activity aria-hidden className="size-3.5" />} value={requestCount}
                series={buckets?.map(bucket => bucket.requests)} seriesLabel="所选时段请求走势" />
        </div>
        <section className={panelClass}>
            <div className="mb-3 flex items-center justify-between gap-2">
                <h4 className="inline-flex items-center gap-2 text-sm font-semibold"><ChartNoAxesColumn aria-hidden className="size-4 text-muted-foreground" />用量活动</h4>
                {hasActivity && <span className="text-xs text-muted-foreground">积分</span>}
            </div>
            {error ? <div className="flex flex-wrap items-center gap-3 text-sm">
                <p role="status" className="text-muted-foreground">{error}</p>
                {needsScope ? <Button type="button" size="sm" variant="outline" onClick={() => loginAccount("/account?section=usage")}>重新授权</Button>
                    : <Button type="button" size="sm" variant="outline" onClick={onRetry}>重试</Button>}
            </div> : loading ? <p role="status" className="py-6 text-center text-sm text-muted-foreground">正在加载用量…</p>
                : buckets && hasActivity ? <ActivityBars key={period} buckets={buckets} hourly={hourly} />
                    : <p role="status" className="py-6 text-center text-sm text-muted-foreground">该时段暂无用量记录</p>}
        </section>
    </section>;
}
