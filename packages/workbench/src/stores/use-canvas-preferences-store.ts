import { create } from "zustand";
import { persist } from "zustand/middleware";

export type CanvasPreferences = {
    alwaysShowPanels: boolean;
    showCanvasReferencePicker: boolean;
    matchNodePanelWidth: boolean;
    hideImageBackground: boolean;
    showAgent: boolean;
    developerMode: boolean;
};

export const defaultCanvasPreferences: CanvasPreferences = {
    alwaysShowPanels: false,
    showCanvasReferencePicker: false,
    matchNodePanelWidth: false,
    hideImageBackground: false,
    showAgent: false,
    developerMode: false,
};

type CanvasPreferencesStore = CanvasPreferences & {
    updateCanvasPreference: <K extends keyof CanvasPreferences>(key: K, value: CanvasPreferences[K]) => void;
};

export const useCanvasPreferencesStore = create<CanvasPreferencesStore>()(persist(
    (set) => ({
        ...defaultCanvasPreferences,
        updateCanvasPreference: (key, value) => set({ [key]: value }),
    }),
    {
        name: "infinite-canvas-v1:canvas_preferences",
        partialize: ({ updateCanvasPreference: _, ...preferences }) => preferences,
    },
));
