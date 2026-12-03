import { solarClockInstant, solarPosition, sunEvents } from "@pascal-app/viewer";
import type { ShadowTime, Vector } from "../session";

const latitude = 35;
const longitude = 0;
export const defaultShadowTime: ShadowTime = { month: 4, minutes: 9 * 60 };

// Use a fixed site and mid-month day so the preview is repeatable across devices.
const shadowDay = (month: number) => new Date(2000, month - 1, 15);
export const shadowHours = (month: number) => sunEvents(shadowDay(month), latitude, longitude)
    ?? { sunrise: 6 * 60, sunset: 18 * 60 };

export function shadowDirection({ month, minutes }: ShadowTime): Vector {
    const instant = solarClockInstant(shadowDay(month), longitude, minutes);
    const { azimuth, elevation } = solarPosition(instant, latitude, longitude);
    const bearing = azimuth * Math.PI / 180;
    const height = Math.max(elevation, 0) * Math.PI / 180;
    return [Math.sin(bearing) * Math.cos(height), Math.sin(height), -Math.cos(bearing) * Math.cos(height)];
}
