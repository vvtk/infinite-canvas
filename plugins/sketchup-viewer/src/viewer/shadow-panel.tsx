import { useId, useMemo } from "react";
import { Sun } from "lucide-react";
import type { ShadowTime } from "../session";
import { shadowHours } from "./shadow-time";

const months = Array.from({ length: 12 }, (_, index) => index + 1);
const formatTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

export function ShadowPanel({ time, onChange, busy }: {
    time: ShadowTime;
    onChange(time: ShadowTime): void;
    busy: boolean;
}) {
    const monthId = useId();
    const timeId = useId();
    const { sunrise, sunset } = useMemo(() => shadowHours(time.month), [time.month]);
    return <div className="shadow-panel" role="group" aria-label="阴影日照设置" inert={busy}>
        <Sun className="shadow-icon" aria-hidden="true" />
        <div className="shadow-slider">
            <label htmlFor={monthId}>月份 <output>{time.month} 月</output></label>
            <input id={monthId} className="shadow-month" type="range" min={1} max={12} value={time.month}
                aria-valuetext={`${time.month} 月`} onChange={event => {
                    const month = event.target.valueAsNumber;
                    const { sunrise, sunset } = shadowHours(month);
                    onChange({ month, minutes: Math.max(sunrise, Math.min(sunset, time.minutes)) });
                }} />
            <div className="shadow-ticks" aria-hidden="true">{months.map(month => <span key={month}>{month}</span>)}</div>
        </div>
        <div className="shadow-slider">
            <label htmlFor={timeId} title="北纬 35° 的示意日照">时刻 <output>{formatTime(time.minutes)}</output></label>
            <input id={timeId} className="shadow-clock" type="range" min={sunrise} max={sunset} value={time.minutes}
                aria-valuetext={formatTime(time.minutes)} onChange={event => onChange({ ...time, minutes: event.target.valueAsNumber })} />
            <div className="shadow-ticks" aria-hidden="true"><span>{formatTime(sunrise)}</span><span>中午</span><span>{formatTime(sunset)}</span></div>
        </div>
    </div>;
}
