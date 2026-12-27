import { create } from "zustand";
import { installing, type InstallStep, type InstallTask } from "@infinite-canvas/shared/install-progress";

interface InstallState {
    tasks: InstallTask[];
    open: boolean;
    setOpen(open: boolean): void;
    receive(tasks: InstallTask[]): void;
    step(id: string, step: InstallStep & Partial<Pick<InstallTask, "name" | "pluginId" | "action">>): void;
}

function retain(tasks: InstallTask[], open: boolean) {
    if (open) return tasks;
    return tasks.some(t => installing(t) || t.status === "failed") ? tasks.filter(t => t.status !== "cancelled") : [];
}

export function hostInstalling(pluginId: string, kind?: InstallTask["kind"]) {
    return useInstallStore.getState().tasks.some(t => t.hostInitiated && t.pluginId === pluginId && (!kind || t.kind === kind) && installing(t));
}

export const useInstallStore = create<InstallState>((set, get) => ({
    tasks: [], open: false,
    setOpen(open) {
        const tasks = get().tasks.filter(t => open || t.status !== "failed");
        set({ open, tasks: retain(tasks, open) });
    },
    receive(incoming) {
        const tasks = new Map(get().tasks.map(task => [task.id, task]));
        for (const task of incoming) {
            const previous = tasks.get(task.id);
            if (previous && !installing(previous)) continue;
            if (task.status === "completed" && task.pluginId) {
                for (const old of tasks.values()) {
                    if (old.status === "failed" && old.pluginId === task.pluginId && old.kind === task.kind) tasks.delete(old.id);
                }
            }
            tasks.set(task.id, task);
        }
        set({ tasks: retain([...tasks.values()], get().open) });
    },
    step(id, step) {
        const task = get().tasks.find(t => t.id === id);
        if (!task || !installing(task)) return;
        get().receive([{ ...task, received: undefined, total: undefined, progress: undefined, ...step }]);
    },
}));
