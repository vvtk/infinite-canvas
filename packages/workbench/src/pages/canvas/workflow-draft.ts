import { nanoid } from "nanoid";
import type { CanvasGraph } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { LibraryData, LibraryItem } from "@workbench/services/cloud/admin";
import type { WorkflowEditorMedia } from "@workbench/services/cloud/tutorial-workflow-editor";
import { storage } from "@workbench/services/storage/runtime";
import { initialPreferences, type CanvasProject, type CanvasSaveReceipt, type CanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { CanvasSession } from "@workbench/lib/canvas/canvas-session";

export type TutorialSettings = Pick<LibraryData, "title" | "description" | "category" | "tags" | "coverUrl">;
export type WorkflowDetails = { data: TutorialSettings; published: boolean; position: number };
export type WorkflowDraft = WorkflowDetails & { project: CanvasProject; media: WorkflowEditorMedia[]; base?: Pick<LibraryItem, "id" | "revision">; dirty: boolean };

export function tutorialSettings({ title, description, category, tags, coverUrl }: TutorialSettings): TutorialSettings {
    return { title, description, category, tags, coverUrl };
}

export function newWorkflowDraft(graph: CanvasGraph, media: WorkflowEditorMedia[], item?: LibraryItem): WorkflowDraft {
    const data = item ? tutorialSettings(item.data) : { title: "", description: "", category: "", tags: [], coverUrl: "" };
    const now = new Date().toISOString();
    return {
        project: { schemaVersion: 1, id: `workflow-draft:${nanoid()}`, title: data.title, createdAt: now, updatedAt: now, ...initialPreferences, ...graph },
        data, published: item?.published ?? false, position: item?.position ?? 0,
        base: item && { id: item.id, revision: item.revision }, media, dirty: false,
    };
}

export function workflowDraftKey(userId: string, id?: string) {
    return `tutorial-workflow-draft:${JSON.stringify([userId, id ?? "new"])}`;
}

export function openWorkflowDraft(key: string, initial: WorkflowDraft, signal: AbortSignal, notify: (draft: WorkflowDraft, error?: string) => void) {
    let draft = initial;
    let nextSave = Promise.resolve();
    let removed = false;
    const listeners = new Set<(receipt: CanvasSaveReceipt) => void>();
    const write = (next: WorkflowDraft, commit?: Parameters<CanvasStore["updateProject"]>[2]) => {
        if (removed) return Promise.resolve();
        draft = next;
        if (!signal.aborted) notify(draft);
        const project = next.project;
        const receipt = { projectId: project.id, revision: commit?.revision ?? 0, snapshot: project, commit };
        nextSave = nextSave.catch(() => {}).then(async () => {
            try { await storage.preferences.setItem(key, next); }
            catch (error) {
                if (!signal.aborted) notify(draft, "浏览器草稿保存失败，请保留当前页面");
                listeners.forEach(listener => listener({ ...receipt, status: "failed", code: "STORAGE_UNAVAILABLE" }));
                throw error;
            }
            listeners.forEach(listener => listener({ ...receipt, status: "saved" }));
        });
        void nextSave.catch(() => {});
        return nextSave;
    };
    const session = new CanvasSession({ project: initial.project, tutorial: true, store: {
        openProject: id => id === draft.project.id ? draft.project : null,
        updateProject: (_id, patch, commit) => { void write({ ...draft, dirty: draft.dirty || !!commit, project: { ...draft.project, ...patch } }, commit); },
        flush: async () => { await nextSave.catch(() => write(draft)); },
        subscribeSaves: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    } });
    return {
        session,
        get draft() { return draft; },
        write,
        async remove() {
            await nextSave.catch(() => {});
            await storage.preferences.removeItem(key);
            removed = true;
        },
    };
}
