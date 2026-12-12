import { editCanvasVideo as encodeVideo } from "@infinite-canvas/video-runtime/engine";
import type { VideoEdit } from "@infinite-canvas/video-runtime/plan";
import classWorkerURL from "video-edit:worker";
import coreURL from "video-edit:core";
import wasmURL from "video-edit:wasm";

export function editCanvasVideo(edit: VideoEdit, signal: AbortSignal, onPhase: (phase: "loading" | "encoding") => void) {
    return encodeVideo(edit, signal, onPhase, { classWorkerURL, coreURL, wasmURL });
}
