import { prepare as prepareCad } from "./autocad/install.js";
import { prepare as prepareSketchup } from "./sketchup/install.js";
import { logger } from "./utils/logger.js";

type NativePreflightMode = "cad" | "sketchup";
type NativePreflightState = "starting" | "ready" | "failed";
type NativePreflightReporter = (mode: NativePreflightMode, state: NativePreflightState) => void;
type NativePreparer = (signal: AbortSignal) => Promise<unknown>;

const reportToDesktop: NativePreflightReporter = (mode, state) => {
    if (process.connected) process.send?.({ type: "desktop-preflight", mode, state });
};

export async function prepareDesktopNativeBridges(signal = new AbortController().signal,
    prepare: Record<NativePreflightMode, NativePreparer> = { cad: prepareCad, sketchup: prepareSketchup },
    report: NativePreflightReporter = reportToDesktop) {
    let ready = true;
    for (const mode of ["cad", "sketchup"] as const) {
        report(mode, "starting");
        try {
            await prepare[mode](signal);
            report(mode, "ready");
        } catch (error) {
            ready = false;
            logger.warn("桌面原生 MCP 预装失败", { mode, error });
            report(mode, "failed");
        }
    }
    return ready;
}
