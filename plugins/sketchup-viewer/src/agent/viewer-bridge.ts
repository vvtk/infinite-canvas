import type { DisplayState, SavedView } from "../session";
import type { Tool } from "../viewer/viewport";
import type { probeGeometry, ProbeSegment } from "../viewer/geometry-probe";
import type { inspectLoadedModel, InspectionTarget } from "./model-stats";

export type ViewerState = {
    model: { name: string; mimeType: string; pending: boolean } | null;
    previousModelName: string | null;
    view: { camera: SavedView["camera"]; display: DisplayState; selection: string | null; tool: Tool } | null;
};

type Section = DisplayState["section"];
type SectionInput = { axis: "x" | "y" | "z"; offset?: number; reversed?: boolean } | null;

export function createSectionPreview() {
    let pending: { run: AbortSignal; original: Section } | undefined;
    return {
        change(current: Section, section: SectionInput, run: AbortSignal, keep = false): Section {
            if (!section || keep) pending = undefined;
            else if (pending?.run !== run) pending = { run, original: current };
            return section && { axis: section.axis, offset: section.offset ?? 0.5, reversed: section.reversed ?? false };
        },
        // 取消排队中的另一轮对话时，不动正在执行的剖切。
        restore(run?: AbortSignal) {
            if (!pending || (run && run !== pending.run)) return;
            const { original } = pending;
            pending = undefined;
            return original;
        },
        clear() { pending = undefined; },
    };
}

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
        section?: SectionInput;
        keepSection?: boolean;
    }, signal: AbortSignal, run: AbortSignal): Promise<ViewerState>;
    restoreSection(run: AbortSignal): void;
    capture(signal: AbortSignal): Promise<void>;
};
