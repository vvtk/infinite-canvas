import type { DisplayState, SavedView } from "../session";
import type { Tool } from "../viewer/viewport";
import type { probeGeometry, ProbeSegment } from "../viewer/geometry-probe";
import type { inspectLoadedModel, InspectionTarget } from "./model-stats";

export type ViewerState = {
    model: { name: string; mimeType: string; pending: boolean } | null;
    previousModelName: string | null;
    view: { camera: SavedView["camera"]; display: DisplayState; selection: string | null; tool: Tool } | null;
};

export type ViewerBridge = {
    getView(signal: AbortSignal): Promise<ViewerState>;
    inspectCurrent(target: InspectionTarget | undefined, signal: AbortSignal): Promise<{ name: string } & ReturnType<typeof inspectLoadedModel>>;
    probeCurrent(segments: ProbeSegment[], signal: AbortSignal): Promise<{ name: string } & ReturnType<typeof probeGeometry>>;
    readGlb(source: "current" | "previous", signal: AbortSignal): Promise<{ name: string; bytes: ArrayBuffer }>;
    importModel(file: File, signal: AbortSignal, preset?: "top", staged?: boolean): Promise<ViewerState>;
    saveArtifact(file: File, signal: AbortSignal): Promise<void>;
    setView(input: {
        preset?: "front" | "back" | "left" | "right" | "top" | "fit";
        tool?: Tool;
        selection?: string;
        display?: Partial<DisplayState>;
        section?: { axis: "x" | "y" | "z"; offset?: number; reversed?: boolean } | null;
    }, signal: AbortSignal): Promise<ViewerState>;
    capture(signal: AbortSignal): Promise<void>;
};
