import { create } from "zustand";
import type { CanvasNodeResource } from "@infinite-canvas/plugin-sdk";

export type CanvasVideoTool = {
    sessionId: string;
    nodeId: string;
    mode: "capture" | "trim" | "upscale";
    source: CanvasNodeResource;
    controller: AbortController;
};

export const useCanvasVideoToolStore = create<{
    tool: CanvasVideoTool | null;
    open: (tool: Omit<CanvasVideoTool, "controller">) => void;
    close: () => void;
}>((set, get) => ({
    tool: null,
    open: (tool) => {
        get().tool?.controller.abort();
        set({ tool: { ...tool, controller: new AbortController() } });
    },
    close: () => {
        const tool = get().tool;
        set({ tool: null });
        tool?.controller.abort();
    },
}));
