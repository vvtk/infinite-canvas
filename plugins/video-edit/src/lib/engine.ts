import { renderTimelineVideo as encodeTimeline } from "@infinite-canvas/video-runtime/timeline-engine";
import type { Timeline } from "@infinite-canvas/video-runtime/timeline";
import classWorkerURL from "video-edit:worker";
import coreURL from "video-edit:core";
import wasmURL from "video-edit:wasm";

export function renderTimelineVideo(timeline: Timeline, media: ReadonlyMap<string, Blob>, overlays: ReadonlyMap<string, Blob>, signal: AbortSignal, onPhase: (phase: "loading" | "encoding") => void) {
    return encodeTimeline(timeline, media, overlays, signal, onPhase, { classWorkerURL, coreURL, wasmURL });
}
